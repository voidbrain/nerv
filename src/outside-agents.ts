/**
 * B-368-T04: an agent outside NERV (a coordinator subagent, a session on another machine) registers itself with
 * `nerv agent start`, keeps its record alive with `nerv agent beat` and ends it with `nerv agent end`. The coding jobs
 * list shows it read-only (no output, no stop) while it runs.
 * F-276-T01: an agent has a name, a step or both. Each start is a record of its own, kept 30 days after its end
 * (src/retention.ts). One with no beat for 30 minutes is lost: nothing is written, whoever reads it sees the last beat.
 */
import type { DatabaseSync } from 'node:sqlite';
import { hideSecrets } from './chat-secrets.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import { formatDate } from './dates.ts';
import { stepName } from './running-agents.ts';
import { transaction } from './sqlite-transaction.ts';
import { QueueStateLog, queueStateTable, workLanes, type WorkLanes } from './work-lanes.ts';

/** An agent with no beat for this long is not heard from any more. */
export const OUTSIDE_AGENT_STALE_MS = 30 * 60_000;

export const AGENT_RESULTS = ['finished', 'failed', 'stopped'] as const;
export type AgentResult = (typeof AGENT_RESULTS)[number];

export interface OutsideAgentRun {
  id: number;
  /** Empty for one that gave only its step. */
  name: string;
  step: string | null;
  what: string;
  pr: number | null;
  since: string;
  /** Its last sign of life. */
  heard: string;
  /** Null while it runs, and for a lost one: nobody knows when that ended. */
  ended: string | null;
  /** What the agent said at its end; `next`: the same name started its next work; `lost`: its beat stopped. */
  how: 'running' | 'lost' | 'next' | AgentResult;
}

/** Which agent speaks: its name, or its step for one without a name; both when it gave both. */
export type OutsideAgentKey = string | { name?: string | null; step?: string | null };

const STEP = /^[a-z0-9][a-z0-9-]*:[A-Za-z0-9][A-Za-z0-9.-]*$/;
const COLUMNS = 'id, name, step, what, pr, since, beat AS heard, ended, how';

const NAME_MAX = 60;
const STEP_MAX = 120;
const WORDS_MAX = 200;
const HIDDEN = '[redacted]';

/**
 * Text from outside as one line: characters nobody sees are gone, and secrets are hidden. A secret that a line break or a
 * control character cuts in two is seen only without it: then nothing of the text is kept.
 */
function oneLine(text: string): string {
  const seen = text.replace(/[\p{Cf}\p{Cs}\p{Co}\p{DI}]+/gu, '').trim();
  const joined = seen.replace(/(?<=\S)[\p{Cc}\p{Zl}\p{Zp}]+(?=\S)/gu, '');
  if (joined !== seen && hideSecrets(joined) !== joined) return HIDDEN;
  return hideSecrets(seen.replace(/[\s\p{Cc}]+/gu, ' '));
}

/** Who works. What is too long or holds a secret is refused, not cut: two agents would become one. */
function whoOf(key: OutsideAgentKey): { name: string; step: string | null } {
  const given = typeof key === 'string' ? { step: key } : key;
  const name = oneLine(given.name ?? '').trim();
  const step = given.step ?? null;
  if (!name && step === null) throw new Error('Say who works: --name NAME, --step REPO:ID or both.');
  if (name.length > NAME_MAX) throw new Error(`--name has at most ${NAME_MAX} characters.`);
  if (step !== null && step.length > STEP_MAX) throw new Error(`--step has at most ${STEP_MAX} characters.`);
  if (name.includes(HIDDEN) || (step !== null && hideSecrets(step) !== step))
    throw new Error('--name and --step take no text that looks like a secret.');
  if (step !== null && !STEP.test(step)) throw new Error('--step is REPO:ID: the repository, a colon, then the step.');
  return { name, step };
}

export class OutsideAgents {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    queueStateTable(db); // F-276-T02: the tables of the lanes are made together, as the Store opens
    const has = (table: string) =>
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;
    if (has('outside_agent_runs')) return;
    transaction(db, () => {
      if (has('outside_agent_runs')) return;
      db.exec(
        "CREATE TABLE outside_agent_runs(id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', step TEXT, " +
          'what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL, ended TEXT, how TEXT);',
      );
      // The table of B-368-T04 held one row a step: its claims go on here. It stays: an update never drops a table.
      if (has('outside_agents'))
        db.exec(
          'INSERT INTO outside_agent_runs(step, what, pr, since, beat) SELECT step, what, pr, since, beat FROM outside_agents ORDER BY since;',
        );
    });
  }

  /** Registers what an agent does now. A name that runs already has gone on to this: its work before ends here. */
  start(step: string | null, what: string, pr: number | null, now = new Date(), name: string | null = null): void {
    const who = whoOf({ name, step });
    if (pr !== null && !(Number.isInteger(pr) && pr > 0)) throw new Error('--pr is a PR number.');
    // A cut inside an emoji would leave half of it.
    const words = oneLine(what)
      .slice(0, WORDS_MAX)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trim();
    if (!words) throw new Error('--what says in words what the agent is doing.');
    const t = now.toISOString();
    transaction(this.db, () => {
      const before = this.newest(who.name, step);
      if (before && !before.ended && alive(before, now)) {
        if (!who.name)
          throw new Error(`An agent without a name already runs on ${step}: give this one a --name, or end that one.`);
        this.close(before.id, 'next', t);
      }
      this.db
        .prepare('INSERT INTO outside_agent_runs(name, step, what, pr, since, beat) VALUES(?, ?, ?, ?, ?, ?)')
        .run(who.name, step, words, pr, t, t);
    });
  }

  /** The agent is still working. */
  beat(key: OutsideAgentKey, now = new Date()): void {
    this.db.prepare('UPDATE outside_agent_runs SET beat = ? WHERE id = ?').run(now.toISOString(), this.current(key).id);
  }

  end(key: OutsideAgentKey, how: AgentResult = 'finished', now = new Date()): void {
    this.close(this.current(key).id, how, now.toISOString());
  }

  /** The records that ended or were last heard from after `from`, oldest first, each as it reads at `now`. */
  history(from: Date, now = new Date()): OutsideAgentRun[] {
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM outside_agent_runs WHERE COALESCE(ended, beat) >= ? ORDER BY since, id`)
      .all(from.toISOString()) as unknown as (Omit<OutsideAgentRun, 'how'> & { how: OutsideAgentRun['how'] | null })[];
    return rows.map((r) => ({ ...r, how: r.how ?? (alive(r, now) ? 'running' : 'lost') }));
  }

  /** F-276-T02: who worked and who waited between `from` and `to`, one lane each, from this database. */
  lanes(from: Date, to: Date, now = new Date()): WorkLanes {
    const runs = this.db
      .prepare(
        'SELECT run_id, repo_id, step_id, agent, model, queue, started, ended, result FROM coding_runs ' +
          'WHERE started < ? AND (ended IS NULL OR ended > ?) ORDER BY started',
      )
      .all(to.toISOString(), from.toISOString()) as Record<string, string | number | null>[];
    const agents = this.history(from, now).filter((r) => r.since < to.toISOString());
    return workLanes({
      from,
      to,
      now,
      runs: runs.map((r) => ({
        runId: r.run_id as string,
        project: r.repo_id as string,
        step: r.step_id as string | null,
        agent: r.agent as string,
        model: r.model as string | null,
        queue: r.queue as number | null,
        started: r.started as string,
        ended: r.ended as string | null,
        result: r.result as string,
      })),
      agents,
      changes: new QueueStateLog(this.db).between(from, to),
    });
  }

  /** The agents still alive at `now`, oldest first, as read-only running jobs of the coding jobs list. */
  running(now = new Date()): CodingJobSummary[] {
    return this.history(new Date(now.getTime() - OUTSIDE_AGENT_STALE_MS), now)
      .filter((r) => r.how === 'running')
      .map((r) => {
        const [repoId = '', stepId = null] = r.step?.split(':') ?? [];
        const jobId = `outside-${r.id}`;
        return {
          jobId,
          worktreeJob: jobId,
          repoId,
          agent: r.name || 'external',
          model: null,
          stepId,
          started: r.since,
          state: 'running' as const,
          external: true as const,
          what: r.what,
          ...(r.pr === null ? {} : { pr: r.pr }),
        };
      });
  }

  /** The newest record of a name, or of a step whose agent gave no name: a step never finds somebody else's. */
  private newest(name: string, step: string | null): OutsideAgentRun | undefined {
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM outside_agent_runs WHERE name = ? AND (name <> '' OR step = ?) ORDER BY id DESC LIMIT 1`,
      )
      .get(name, step) as OutsideAgentRun | undefined;
  }

  /** What the agent does now: only its newest record, so a late word never changes an older one that was lost. */
  private current(key: OutsideAgentKey): OutsideAgentRun {
    const { name, step } = whoOf(key);
    const run = this.newest(name, step);
    const who = [name, step].filter(Boolean).join(' on ');
    if (!run || (step !== null && run.step !== step))
      throw new Error(`No agent ${who} runs: start it with nerv agent start${name ? '' : ', or give its --name'}.`);
    if (run.ended) throw new Error(`${who} has already ended: start it again with nerv agent start.`);
    return run;
  }

  private close(id: number, how: OutsideAgentRun['how'], at: string): void {
    this.db.prepare('UPDATE outside_agent_runs SET ended = ?, how = ? WHERE id = ?').run(at, how, id);
  }
}

const alive = (r: { heard: string }, now: Date) => now.getTime() - Date.parse(r.heard) < OUTSIDE_AGENT_STALE_MS;

/** One record as `nerv agent list` says it. */
export function agentRunLine(r: OutsideAgentRun, now = new Date()): string {
  const when = (iso: string) => {
    const at = formatDate(iso, 'en', { now });
    return `${at.short} ${at.time}`;
  };
  const how =
    r.how === 'running'
      ? 'running'
      : r.how === 'lost'
        ? `not heard from since ${when(r.heard)}`
        : `${r.how === 'next' ? 'went on to its next work' : r.how} ${when(r.ended!)}`;
  const what = r.what + (r.pr === null ? '' : ` (#${r.pr})`);
  return [r.name, r.step && stepName(r.step), what, `since ${when(r.since)}`, how].filter(Boolean).join(' · ');
}
