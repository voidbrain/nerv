/**
 * F-174-T07: the agent of each queue for the agents panel (GET /api/queues/agents): the queue's health joined with the
 * coding job it runs. Plain TypeScript, also for the page; what the agent said last is in last-lines.ts.
 */
import type { CodingJobSummary } from './coding-job-output.ts';
import type { QueueHealth } from './queue-idle.ts';

export interface QueueAgentRow {
  queue: number;
  runner: string;
  /** Null when its job is not in the job list. */
  model: string | null;
  /** The step it is on (repo:ID), its job and when that started; null while it starts nothing. */
  step: string | null;
  jobId: string | null;
  started: string | null;
}

/** As the page reads it: with the agent's last words, null when it said none. */
export type ServedQueueAgent = QueueAgentRow & { line: string | null };

/** `terms`: the runner and model a queue starts its next step with. */
export function queueAgents(
  health: readonly QueueHealth[],
  jobs: readonly CodingJobSummary[],
  terms: (queue: number) => { runner: string; model: string },
): QueueAgentRow[] {
  return health.map(({ queue, job }) => {
    const { runner, model } = terms(queue);
    if (!job) return { queue, runner, model, step: null, jobId: null, started: null };
    const listed = jobs.find((j) => j.jobId === job.jobId);
    return {
      queue,
      runner: job.runner,
      model: listed ? (listed.model ?? 'default') : null,
      step: job.step,
      jobId: job.jobId,
      started: listed?.started ?? null,
    };
  });
}
