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
}

const AGENTS: readonly string[] = ['claude', 'codex', 'opencode'];
const STEP_ID = /^[A-Z]-\d{3}(-T\d{2})?$/;

export class CodingJobs {
  private readonly jobs: EvaJobs;
  private readonly runs = new Map<string, Promise<CodingJobResult | undefined>>();
  private readonly deps: CodingJobDeps;
  constructor(deps: CodingJobDeps) {
    this.deps = deps;
    this.jobs = new EvaJobs(deps.db);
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
    const run = runCodingJobInWorktree(
      { repoId: repo.id, jobId, prompt },
      this.deps.allowlist(),
      this.deps.runnerFor(input.agent, input.model),
    ).then(
      (res) => {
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
        const why = err instanceof Error ? err.message : String(err);
        this.jobs.finish(`coding-${jobId}`, 'failed', why);
        this.deps.notify(`Coding job ${jobId} (${repo.id}, ${input.agent}) could not run: ${why.slice(0, 300)}`);
        return undefined;
      },
    );
    this.runs.set(jobId, run);
    return { jobId, repoId: repo.id, agent: input.agent, state: 'running' };
  }

  /** Resolves when the job has ended (tests and the CLI wait on it). */
  settled(jobId: string): Promise<CodingJobResult | undefined> | undefined {
    return this.runs.get(jobId);
  }
}
