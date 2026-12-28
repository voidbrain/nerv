/** What a queue is doing, as the supervisor's last pass saw it (src/queue-supervisor.ts). Types only. */
import type { GrantState } from './queue-grants.ts';
import type { QueueState } from './queue-health.ts';
import type { QueueCause, QueueHealth } from './queue-idle.ts';
import type { Runner } from './queue-runs.ts';
import type { QueueControl } from './queue-store.ts';
import type { QueueWait } from './queues.ts';

/** What a queue is doing, for the views (F-185-T21). */
export interface QueueStatus {
  queue: number;
  /** F-221-T01: Running, Waiting, Stuck or Idle; F-164-T93: Paused while the owner's control holds it. */
  state: QueueState;
  /** F-164-T93: the owner's Pause or Stop, or null while it runs. */
  control: QueueControl | null;
  /** B-441-T04: NERV's own pause while every open step waits on other work (src/queue-hold.ts), or null. */
  held: string | null;
  /** B-441-T04, review of #1907: NERV's hold has lasted past QUEUE_HOLD_STUCK_MS: the queue is stuck. */
  heldStuck?: boolean;
  /** B-505-T02: the queue is above the count: its running job finishes and nothing new starts. */
  drains?: boolean;
  batch: number | null;
  grant: GrantState | null;
  job: { step: string; jobId: string; runner: string } | null;
  /** Why it starts nothing now, in NERV's language; null while a job runs or nothing is pending. */
  wait: string | null;
  /** B-441-T01: the kinds behind `wait`, for the queue health (src/queue-idle.ts). */
  causes: QueueCause[];
  /** B-545: the approval id of the card behind the cause 'card'. */
  approval?: string | null;
  /** F-268-T07: the subscription's window behind the cause 'window'. */
  window?: QueueHealth['window'];
  /** B-604: the queue's latest approval as this pass read it, once it waits for the owner's Save (null: none). */
  standing?: string | null;
  /** B-604: with it, the agent that Save approves. */
  agent?: Runner;
  /** F-185-T25: the agent has no current model for the batch's tier, so its default runs. */
  tierNote?: string;
  waiting: QueueWait[];
}
