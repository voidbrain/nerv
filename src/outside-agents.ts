/**
 * B-368-T04: an agent outside NERV (a coordinator subagent, a session on another machine) registers itself with
 * `nerv agent start --step REPO:ID --what WORDS [--pr N]`, keeps the claim alive with `nerv agent beat` and ends it with
 * `nerv agent end`. The coding jobs list shows it read-only (no output, no stop) while it runs; a claim with no
 * heartbeat for 30 minutes ends on its own, read at the time of the list, so a crashed agent needs no cleanup job.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { CodingJobSummary } from './coding-job-output.ts';

/** A claim with no heartbeat for this long is over. */
export const OUTSIDE_AGENT_STALE_MS = 30 * 60_000;

const STEP = /^[a-z0-9][a-z0-9-]*:[A-Za-z0-9][A-Za-z0-9.-]*$/;

export class OutsideAgents {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS outside_agents(step TEXT PRIMARY KEY, runner TEXT NOT NULL, what TEXT NOT NULL, pr INTEGER, ' +
        'since TEXT NOT NULL, beat TEXT NOT NULL);',
    );
  }

  /** Registers the claim on a step (or restarts it: `since` and the heartbeat move to now). */
  start(step: string, what: string, pr: number | null, now = new Date(), runner = 'external'): void {
    if (!STEP.test(step)) throw new Error('--step is REPO:ID: the repository, a colon, then the step.');
    if (pr !== null && !(Number.isInteger(pr) && pr > 0)) throw new Error('--pr is a PR number.');
    // A newline would forge lines in what the list shows.
    const words = what.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!words) throw new Error('--what says in words what the agent is doing.');
    const t = now.toISOString();
    this.db
      .prepare('INSERT OR REPLACE INTO outside_agents(step, runner, what, pr, since, beat) VALUES(?, ?, ?, ?, ?, ?)')
      .run(step, runner, words, pr, t, t);
  }

  /** The agent is still working on the step. */
  beat(step: string, now = new Date()): void {
    const r = this.db.prepare('UPDATE outside_agents SET beat = ? WHERE step = ?').run(now.toISOString(), step);
    if (!r.changes) throw new Error(`${step} has no running claim: start it with nerv agent start.`);
  }

  end(step: string): void {
    this.db.prepare('DELETE FROM outside_agents WHERE step = ?').run(step);
  }

  /** The claims still alive at `now`, oldest first, as read-only running jobs of the coding jobs list. */
  running(now = new Date()): CodingJobSummary[] {
    const rows = this.db
      .prepare('SELECT step, runner, what, pr, since, beat FROM outside_agents ORDER BY since, step')
      .all() as { step: string; runner: string; what: string; pr: number | null; since: string; beat: string }[];
    return rows
      .filter((r) => now.getTime() - Date.parse(r.beat) < OUTSIDE_AGENT_STALE_MS)
      .map((r) => {
        const at = r.step.indexOf(':');
        const jobId = `outside-${r.step.replace(':', '-').replace(/\./g, '-').toLowerCase()}`;
        return {
          jobId,
          worktreeJob: jobId,
          repoId: r.step.slice(0, at),
          agent: r.runner,
          model: null,
          stepId: r.step.slice(at + 1),
          started: r.since,
          state: 'running' as const,
          external: true as const,
          what: r.what,
          ...(r.pr === null ? {} : { pr: r.pr }),
        };
      });
  }
}
