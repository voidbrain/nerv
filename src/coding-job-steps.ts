import type { DatabaseSync } from 'node:sqlite';
import type { AgentUsage } from './coding-usage.ts';
import {
  CODING_INSTRUCTION_FILES,
  runCodingJobInWorktree,
  type AllowedCodingRepo,
  type CodingJobAgentRunner,
  type CodingJobResult,
  type CodingRoute,
} from './coding-job.ts';

/**
 * F-128-T02: a coding job longer than one step (coding-job contract, "Coding agent"). Each step runs in a fresh session
 * in the job's own worktree; what a step leaves for the next (its handoff) is persisted here, so a NERV restart between
 * steps loses nothing. A step is claimed before it runs, and a claimed step never runs again: one found still claimed
 * after a restart was cut off, and the job stops there for the owner instead of running it twice.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS coding_job_plans(
  job_id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  model TEXT,
  step_id TEXT,
  prompt TEXT NOT NULL,
  created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS coding_job_steps(
  job_id TEXT NOT NULL REFERENCES coding_job_plans(job_id),
  idx INTEGER NOT NULL,
  instruction TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed','interrupted')),
  handoff TEXT,
  ended TEXT,
  PRIMARY KEY(job_id, idx))`;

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

/** The longest plan a job takes, and the longest handoff kept from one step. */
export const MAX_CODING_STEPS = 20;
const MAX_HANDOFF_CHARS = 8_000;

export class CodingJobSteps {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
  }

  plan(plan: CodingJobPlan, instructions: readonly string[]): void {
    this.db
      .prepare(
        'INSERT INTO coding_job_plans(job_id, repo_id, agent, model, step_id, prompt, created) VALUES(?, ?, ?, ?, ?, ?, ?)',
      )
      .run(plan.jobId, plan.repoId, plan.agent, plan.model, plan.stepId, plan.prompt, new Date().toISOString());
    const add = this.db.prepare(
      "INSERT INTO coding_job_steps(job_id, idx, instruction, state) VALUES(?, ?, ?, 'pending')",
    );
    instructions.forEach((instruction, idx) => add.run(plan.jobId, idx, instruction));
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
    this.db
      .prepare('UPDATE coding_job_steps SET state = ?, handoff = ?, ended = ? WHERE job_id = ? AND idx = ?')
      .run(state, handoff, new Date().toISOString(), jobId, idx);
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
  return `${res.testResult.summary}\n\nChanges so far:\n${res.diffSummary}`.slice(0, MAX_HANDOFF_CHARS);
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
  const plan = store.find(jobId);
  if (!plan) throw new Error(`Coding job ${jobId} has no step plan.`);
  const cut = store.steps(jobId).find((s) => s.state === 'running');
  if (cut) {
    store.end(jobId, cut.idx, 'interrupted', null);
    throw new Error(
      `Step ${cut.idx + 1} of coding job ${jobId} was running when NERV stopped; it is not run again. The steps after it wait for the owner.`,
    );
  }
  const spend = { tokens: 0, costUsd: 0 };
  const usage: AgentUsage[] = [];
  let last: CodingJobResult | undefined;
  for (;;) {
    const steps = store.steps(jobId);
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
