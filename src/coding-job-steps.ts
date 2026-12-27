import type { DatabaseSync } from 'node:sqlite';
import { hideSecrets } from './chat-secrets.ts';
import type { AgentUsage } from './coding-usage.ts';
import {
  CODING_INSTRUCTION_FILES,
  runCodingJobInWorktree,
  type AllowedCodingRepo,
  type CodingJobAgentRunner,
  type CodingJobResult,
  type CodingRoute,
} from './coding-job.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-128-T02: a coding job longer than one step (coding-job contract, "Coding agent"). Each step runs in a fresh session
 * in the job's own worktree; what a step leaves for the next (its handoff) is persisted here, so a NERV restart between
 * steps loses nothing. A step is claimed before it runs, and a claimed step never runs again: one found still claimed
 * after a restart was cut off, and the job stops there for the owner instead of running it twice.
 * B-598-T03: the tables get each text with its secrets hidden (`hidden` says so); the real ones stay in memory while the
 * job runs. After a restart they are gone, and such a job does not go on.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS coding_job_plans(
  job_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  step_id TEXT,
  prompt TEXT NOT NULL,
  created TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS coding_job_steps(
  job_id TEXT NOT NULL REFERENCES coding_job_plans(job_id),
  idx INTEGER NOT NULL,
  instruction TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed','interrupted')),
  handoff TEXT,
  ended TEXT,
  PRIMARY KEY(job_id, idx))`;

/** As B-444-T12: the look and the ALTER are one write transaction, so a second process cannot add the column between. */
export function codingJobStepsSchema(db: DatabaseSync): void {
  transaction(db, () => {
    db.exec(SCHEMA);
    const columns = db.prepare('PRAGMA table_info(coding_job_plans)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'hidden'))
      db.exec('ALTER TABLE coding_job_plans ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
  });
}

export interface CodingJobPlan {
  jobId: string;
  repoId: string;
  agent: string;
  model: string | null;
  stepId: string | null;
  prompt: string;
}

export interface CodingJobStepRow {
  idx: number;
  instruction: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'interrupted';
  handoff: string | null;
}

type Hide = (text: string) => string;
type RealStep = Pick<CodingJobStepRow, 'instruction' | 'handoff'>;

/** The longest plan a job takes, and the longest handoff kept from one step. */
export const MAX_CODING_STEPS = 20;
const MAX_HANDOFF_CHARS = 8_000;

export class CodingJobSteps {
  private readonly db: DatabaseSync;
  /** B-598-T03: what the jobs that run now were given, and what hides a secret in it. Never in the database. */
  private readonly real = new Map<string, { hide: Hide; prompt: string; steps: RealStep[] }>();
  constructor(db: DatabaseSync) {
    this.db = db;
    codingJobStepsSchema(db);
  }

  plan(plan: CodingJobPlan, instructions: readonly string[], hide: Hide = hideSecrets): void {
    const kept = [plan.prompt, ...instructions].map(hide);
    const hidden = kept.some((text, i) => text !== [plan.prompt, ...instructions][i]);
    this.db
      .prepare(
        'INSERT INTO coding_job_plans(job_id, repo_id, agent, model, step_id, prompt, created, hidden) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        plan.jobId,
        plan.repoId,
        plan.agent,
        plan.model,
        plan.stepId,
        kept[0]!,
        new Date().toISOString(),
        Number(hidden),
      );
    const add = this.db.prepare(
      "INSERT INTO coding_job_steps(job_id, idx, instruction, state) VALUES(?, ?, ?, 'pending')",
    );
    kept.slice(1).forEach((instruction, idx) => add.run(plan.jobId, idx, instruction));
    this.real.set(plan.jobId, {
      hide,
      prompt: plan.prompt,
      steps: instructions.map((instruction) => ({ instruction, handoff: null })),
    });
  }

  /** The real texts are let go of: the job ended. */
  letGo(jobId: string): void {
    this.real.delete(jobId);
  }

  /** Starts the job's run; one that does not start lets go of them too. */
  starting(jobId: string, start: () => void): void {
    try {
      start();
    } catch (e) {
      this.letGo(jobId);
      throw e;
    }
  }

  /** Whether the tables have this job only with a secret hidden. */
  hides(jobId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM coding_job_plans WHERE job_id = ? AND hidden = 1').get(jobId);
  }

  /** Throws when a step was running as NERV stopped: it is marked interrupted and not run again. */
  mustNotBeCutOff(jobId: string): void {
    const cut = this.steps(jobId).find((s) => s.state === 'running');
    if (!cut) return;
    this.end(jobId, cut.idx, 'interrupted', null);
    throw new Error(
      `Step ${cut.idx + 1} of coding job ${jobId} was running when NERV stopped; it is not run again. The steps after it wait for the owner.`,
    );
  }

  /**
   * B-598-T03: at the service's start, before any job runs: the jobs that were in a step when NERV stopped, and those
   * whose next step needs a secret that is gone, in words for the owner. The step is marked interrupted, so it is once.
   */
  takeCutOff(): string[] {
    const cut = this.db
      .prepare(
        `SELECT p.job_id AS jobId, p.hidden, min(s.idx) AS idx,
           (SELECT count(*) FROM coding_job_steps WHERE job_id = p.job_id) AS steps
         FROM coding_job_plans p JOIN coding_job_steps s ON s.job_id = p.job_id
         WHERE (s.state = 'running' OR (s.state = 'pending' AND p.hidden = 1))
           AND EXISTS (SELECT 1 FROM coding_job_steps WHERE job_id = p.job_id AND state IN ('running', 'done'))
           AND NOT EXISTS (SELECT 1 FROM coding_job_steps WHERE job_id = p.job_id AND state IN ('failed', 'interrupted'))
         GROUP BY p.job_id ORDER BY p.created, p.job_id`,
      )
      .all() as { jobId: string; hidden: number; idx: number; steps: number }[];
    return cut.map(({ jobId, hidden, idx, steps }) => {
      this.end(jobId, idx, 'interrupted', null);
      return (
        `Coding job ${jobId} stopped with NERV at step ${idx + 1} of ${steps} and does not go on by itself` +
        `${hidden ? ': it had a secret, which NERV does not keep on disk' : ''}. Its work is on its branch and in its ` +
        `folder. To go on, start the job again${hidden ? ' with the secret' : ''}.`
      );
    });
  }

  /** Throws when nothing of the job can run: a step was cut off, no step is left, or its secret is gone. */
  mustGoOn(jobId: string): void {
    this.mustNotBeCutOff(jobId);
    const next = this.steps(jobId).find((s) => s.state === 'pending');
    if (!next) throw new Error(`Coding job ${jobId} has no step left to run.`);
    if (!this.real.has(jobId) && this.hides(jobId))
      throw new Error(
        `Step ${next.idx + 1} of coding job ${jobId} is next, but the job had a secret, and NERV does not keep secrets on disk: start the job again with it.`,
      );
  }

  /** The plan and its steps with their real texts, for the run. */
  toRun(jobId: string): { plan: CodingJobPlan; steps: CodingJobStepRow[] } | undefined {
    const plan = this.find(jobId);
    if (!plan) return undefined;
    const kept = this.steps(jobId);
    let real = this.real.get(jobId);
    if (!real) {
      if (this.hides(jobId)) this.mustGoOn(jobId);
      real = {
        hide: hideSecrets,
        prompt: plan.prompt,
        steps: kept.map(({ instruction, handoff }) => ({ instruction, handoff })),
      };
      this.real.set(jobId, real);
    }
    return { plan: { ...plan, prompt: real.prompt }, steps: kept.map((s, i) => ({ ...s, ...real.steps[i] })) };
  }

  find(jobId: string): CodingJobPlan | undefined {
    const row = this.db
      .prepare(
        'SELECT job_id AS jobId, repo_id AS repoId, agent, model, step_id AS stepId, prompt FROM coding_job_plans WHERE job_id = ?',
      )
      .get(jobId) as CodingJobPlan | undefined;
    return row ? { ...row } : undefined;
  }

  steps(jobId: string): CodingJobStepRow[] {
    return (
      this.db
        .prepare('SELECT idx, instruction, state, handoff FROM coding_job_steps WHERE job_id = ? ORDER BY idx')
        .all(jobId) as unknown as CodingJobStepRow[]
    ).map((r) => ({ ...r, idx: Number(r.idx) }));
  }

  /** Claims a pending step; false when it was already claimed (it never runs twice). */
  claim(jobId: string, idx: number): boolean {
    const res = this.db
      .prepare("UPDATE coding_job_steps SET state = 'running' WHERE job_id = ? AND idx = ? AND state = 'pending'")
      .run(jobId, idx);
    return Number(res.changes) === 1;
  }

  end(jobId: string, idx: number, state: 'done' | 'failed' | 'interrupted', handoff: string | null): void {
    const real = this.real.get(jobId);
    // Hidden before it is cut: a part of a secret no longer looks like one.
    const kept = handoff && (real?.hide ?? hideSecrets)(handoff);
    if (kept !== handoff) this.db.prepare('UPDATE coding_job_plans SET hidden = 1 WHERE job_id = ?').run(jobId);
    if (real?.steps[idx]) real.steps[idx].handoff = handoff && handoff.slice(0, MAX_HANDOFF_CHARS);
    this.db
      .prepare('UPDATE coding_job_steps SET state = ?, handoff = ?, ended = ? WHERE job_id = ? AND idx = ?')
      .run(state, kept && kept.slice(0, MAX_HANDOFF_CHARS), new Date().toISOString(), jobId, idx);
  }
}

/**
 * The prompt of one step: the whole job, the instruction files it reloads (a fresh session has none of the earlier
 * ones in context), the handoffs of the steps before it, then this step.
 */
export function codingStepPrompt(plan: CodingJobPlan, steps: readonly CodingJobStepRow[], idx: number): string {
  const handoffs = steps
    .filter((s) => s.idx < idx && s.state === 'done')
    .map((s) => `Handoff from step ${s.idx + 1}:\n${s.handoff ?? '(none)'}`);
  return [
    plan.prompt,
    `This is step ${idx + 1} of ${steps.length} of coding job ${plan.jobId}, in a fresh session. Read ` +
      `${CODING_INSTRUCTION_FILES.join(', ')} again before you start; nothing from the earlier sessions is in context ` +
      'except the handoffs below.',
    ...handoffs,
    `Step ${idx + 1}: ${steps[idx]!.instruction}`,
    'End with a short handoff for the next step: what you did, what is left, and anything it must know.',
  ].join('\n\n');
}

function handoffOf(res: CodingJobResult): string {
  return `${res.testResult.summary}\n\nChanges so far:\n${res.diffSummary}`;
}

/**
 * Runs the job's remaining steps in order, each in a fresh session (one runner call) in the job's worktree, each passing
 * F-128-T01 admission with its own prompt when a route is given. Stops at the first step that does not complete; the
 * steps after it stay pending. A step still claimed from an earlier run is marked interrupted and not run again.
 */
export async function runCodingJobSteps(
  store: CodingJobSteps,
  jobId: string,
  allowlist: readonly AllowedCodingRepo[],
  runner: CodingJobAgentRunner,
  options: {
    signal?: AbortSignal;
    startRef?: string;
    onOutput?: (chunk: string) => void;
    onMessage?: (message: unknown) => void;
    route?: CodingRoute;
    dataDir?: string;
  } = {},
): Promise<CodingJobResult> {
  if (!store.find(jobId)) throw new Error(`Coding job ${jobId} has no step plan.`);
  store.mustNotBeCutOff(jobId);
  const spend = { tokens: 0, costUsd: 0 };
  const usage: AgentUsage[] = [];
  let last: CodingJobResult | undefined;
  for (;;) {
    const { plan, steps } = store.toRun(jobId)!;
    const blocked = steps.find((s) => s.state === 'failed' || s.state === 'interrupted');
    if (blocked)
      throw new Error(`Step ${blocked.idx + 1} of coding job ${jobId} is ${blocked.state}; nothing runs after it.`);
    const next = steps.find((s) => s.state === 'pending');
    if (!next) break;
    if (!store.claim(jobId, next.idx))
      throw new Error(`Step ${next.idx + 1} of coding job ${jobId} is already claimed.`);
    let res: CodingJobResult;
    try {
      res = await runCodingJobInWorktree(
        { repoId: plan.repoId, jobId, prompt: codingStepPrompt(plan, steps, next.idx) },
        allowlist,
        runner,
        options,
      );
    } catch (e) {
      store.end(jobId, next.idx, 'failed', null);
      throw e;
    }
    spend.tokens += res.spend.tokens;
    spend.costUsd += res.spend.costUsd;
    // F-166-T27: every step's usage deltas, in order, so the job's ledger holds each report once.
    usage.push(...(res.spend.usage ?? []));
    const { tokensUnknown, ...resSpend } = res.spend;
    last = {
      ...res,
      spend: {
        ...resSpend,
        ...spend,
        ...(tokensUnknown && !spend.tokens ? { tokensUnknown } : {}),
        ...(usage.length ? { usage: [...usage] } : {}),
      },
    };
    if (res.status !== 'completed' || res.limit) {
      store.end(jobId, next.idx, 'failed', handoffOf(res));
      return last;
    }
    store.end(jobId, next.idx, 'done', handoffOf(res));
  }
  if (!last) throw new Error(`Coding job ${jobId} has no step left to run.`);
  return last;
}
