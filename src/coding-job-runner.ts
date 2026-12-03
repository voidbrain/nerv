import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { CodingAgentKind } from './coding-agents.ts';
import {
  runCodingJobInWorktree,
  type AllowedCodingRepo,
  type CodingJobAgentRunner,
  type CodingJobResult,
} from './coding-job.ts';
import { EvaJobs } from './eva-jobs.ts';
import { JobOutput, type CodingJobSummary, type OutputRead } from './coding-job-output.ts';
export type { CodingJobSummary } from './coding-job-output.ts';
import { NEEDS_ATTENTION, type SessionLimitResumes } from './session-limit-resume.ts';

/**
 * F-090-T07: a coding job started from NERV (docs/decisions/coding-jobs.md). The tool `coding.start_job` only reaches
 * this after the owner's approval card. Starting writes an EVA receipt that locks the repository (one job per
 * repository at a time, a job id never runs twice), then the agent runs in the background in a fresh worktree; the
 * outcome closes the receipt and lands in the owner's inbox. Pushing stays `coding.push_pr`.
 */
export interface CodingJobStart {
  repoId: string;
  agent: CodingAgentKind;
  prompt: string;
  model?: string;
  stepId?: string;
}

export interface CodingJobDeps {
  db: DatabaseSync;
  allowlist: () => readonly AllowedCodingRepo[];
  runnerFor: (agent: CodingAgentKind, model?: string) => CodingJobAgentRunner;
  /** Writes one line to the owner's inbox. */
  notify: (message: string) => void;
  /** F-090-T14: the F-090-T04 resume path a job stopped at its usage limit is handed to, once. */
  sessionLimits?: SessionLimitResumes;
}

/**
 * F-090-T14: OpenCode talks to Ollama directly, so the brain's per-model budget never sees its calls. A job on a local
 * model writes its lease here for its whole run; the service reads it before each model call and the brain counts it.
 * Operational state only: a lease dies with its job, and a service start clears what a crash left.
 */
const LEASES_SCHEMA = `CREATE TABLE IF NOT EXISTS coding_model_leases(
  job_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  started TEXT NOT NULL)`;

/** The newest jobs whose output the service keeps for the dashboard. */
const KEEP_RECENT = 20;

const AGENTS: readonly string[] = ['claude', 'codex', 'opencode'];
const STEP_ID = /^[A-Z]-\d{3}(-T\d{2})?$/;

export class CodingJobs {
  private readonly jobs: EvaJobs;
  private readonly runs = new Map<string, Promise<CodingJobResult | undefined>>();
  /** F-090-T10: live output and a short summary of the newest jobs this service ran (operational, in memory). */
  private readonly recent = new Map<string, { summary: CodingJobSummary; output: JobOutput }>();
  private readonly deps: CodingJobDeps;
  constructor(deps: CodingJobDeps) {
    this.deps = deps;
    this.jobs = new EvaJobs(deps.db);
    deps.db.exec(LEASES_SCHEMA);
    // No job outlives the process that ran it: leases left by a stopped service hold nothing.
    deps.db.exec('DELETE FROM coding_model_leases');
  }

  /** F-090-T14: local model slots held by running coding jobs, per model. */
  modelLeases(): Record<string, number> {
    const rows = this.deps.db.prepare('SELECT model, COUNT(*) AS n FROM coding_model_leases GROUP BY model').all() as {
      model: string;
      n: number;
    }[];
    return Object.fromEntries(rows.map((r) => [r.model, Number(r.n)]));
  }

  /** A limited Claude job: recorded once for the F-090-T04 resume; the same session limited again needs attention. */
  private handOff(jobId: string, res: CodingJobResult): string | undefined {
    const limits = this.deps.sessionLimits;
    if (!res.limit || !limits) return undefined;
    if (limits.list().some((r) => r.target.sessionId === res.limit!.sessionId))
      return `${NEEDS_ATTENTION}: coding job ${jobId} hit its usage limit again on session ${res.limit.sessionId}; it is not resumed a second time.`;
    try {
      limits.record({
        agent: 'claude',
        sessionId: res.limit.sessionId,
        repoPath: res.worktreePath,
        branch: res.branch,
        resetAt: res.limit.resetAt,
      });
      return `Coding job ${jobId} stopped at its usage limit; session ${res.limit.sessionId} resumes once after its limit resets (${new Date(res.limit.resetAt).toISOString()}).`;
    } catch (e) {
      return `${NEEDS_ATTENTION}: coding job ${jobId} stopped at its usage limit and could not be queued to resume: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  start(input: CodingJobStart, sortieId: string): { jobId: string; repoId: string; agent: string; state: 'running' } {
    if (!AGENTS.includes(input.agent)) throw new Error('agent must be claude, codex or opencode.');
    if (input.agent === 'opencode' && !input.model) throw new Error('An opencode job needs a local model.');
    if (input.stepId !== undefined && !STEP_ID.test(input.stepId))
      throw new Error(
        'stepId must be a backlog step id: a letter, a dash, three digits, optionally -T and two digits.',
      );
    const repo = this.deps.allowlist().find((r) => r.id === input.repoId);
    if (!repo)
      throw new Error(`Repository "${input.repoId}" is not in the owner's coding allowlist (config codingRepos).`);
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('A coding job needs a prompt.');
    const jobId = `${(input.stepId ?? 'job').toLowerCase()}-${randomUUID().slice(0, 8)}`;
    this.jobs.begin({
      id: `coding-${jobId}`,
      sortieId,
      key: `coding:${repo.id}`,
      hash: input.agent + ':' + (input.model ?? ''),
    });
    const leased = input.agent === 'opencode' && input.model;
    if (leased)
      this.deps.db
        .prepare('INSERT INTO coding_model_leases(job_id, model, started) VALUES(?, ?, ?)')
        .run(jobId, input.model!, new Date().toISOString());
    const freeLease = () => {
      if (leased) this.deps.db.prepare('DELETE FROM coding_model_leases WHERE job_id = ?').run(jobId);
    };
    const output = new JobOutput();
    const summary: CodingJobSummary = {
      jobId,
      repoId: repo.id,
      agent: input.agent,
      model: input.model ?? null,
      stepId: input.stepId ?? null,
      started: new Date().toISOString(),
      state: 'running',
    };
    this.recent.set(jobId, { summary, output });
    for (const old of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - KEEP_RECENT)))
      this.recent.delete(old);
    const ended = (state: CodingJobSummary['state']) => {
      summary.state = state;
      output.end();
    };
    const run = runCodingJobInWorktree(
      { repoId: repo.id, jobId, prompt },
      this.deps.allowlist(),
      this.deps.runnerFor(input.agent, input.model),
      { onOutput: (chunk) => output.append(chunk) },
    ).then(
      (res) => {
        freeLease();
        ended(res.limit ? 'failed' : res.status);
        const limited = this.handOff(jobId, res);
        if (limited) {
          this.jobs.finish(`coding-${jobId}`, 'failed', 'usage limit');
          this.deps.notify(limited);
          return res;
        }
        this.jobs.finish(
          `coding-${jobId}`,
          res.status === 'completed' ? 'completed' : res.status === 'cancelled' ? 'cancelled' : 'failed',
          res.testResult.summary,
        );
        this.deps.notify(
          `Coding job ${jobId} (${repo.id}, ${input.agent}${input.model ? ' ' + input.model : ''}) ${res.status}: ` +
            `${res.testResult.passed ? 'agent reports success' : 'agent reports a problem'}; branch ${res.branch}; ` +
            `${res.spend.tokens} tokens${res.spend.costUsd ? `, $${res.spend.costUsd.toFixed(2)}` : ''}. ${res.testResult.summary.slice(0, 300)}`,
        );
        return res;
      },
      (err: unknown) => {
        freeLease();
        ended('failed');
        const why = err instanceof Error ? err.message : String(err);
        this.jobs.finish(`coding-${jobId}`, 'failed', why);
        this.deps.notify(`Coding job ${jobId} (${repo.id}, ${input.agent}) could not run: ${why.slice(0, 300)}`);
        return undefined;
      },
    );
    this.runs.set(jobId, run);
    return { jobId, repoId: repo.id, agent: input.agent, state: 'running' };
  }

  /** F-090-T10: the newest jobs, newest first. */
  list(): CodingJobSummary[] {
    return [...this.recent.values()].map((r) => ({ ...r.summary })).reverse();
  }

  /** F-090-T10: a job's redacted output after an offset, or undefined for a job this service does not know. */
  output(jobId: string, after: number): OutputRead | undefined {
    return this.recent.get(jobId)?.output.read(after);
  }

  /** Resolves when the job has ended (tests and the CLI wait on it). */
  settled(jobId: string): Promise<CodingJobResult | undefined> | undefined {
    return this.runs.get(jobId);
  }
}
