/** What a queue is doing, as the supervisor's last pass saw it (src/queue-supervisor.ts). */
import type { GrantState } from './queue-grants.ts';
import type { QueueState } from './queue-health.ts';
import type { QueueCause, QueueHealth } from './queue-idle.ts';
import type { Runner } from './queue-runs.ts';
import type { QueueControl } from './queue-store.ts';
import type { QueueWait } from './queues.ts';

/** The kinds behind a wait: one at least. */
export type QueueCauses = readonly [QueueCause, ...QueueCause[]];

/**
 * Why it starts nothing now, in NERV's language, with the kinds behind it (B-441-T01, src/queue-idle.ts); no words while a
 * job runs or nothing is pending. F-256-T18: words with no cause do not compile: a wait that names none reads as broken,
 * and an update would be undone for it.
 */
type QueueWhy =
  | { readonly wait: null; readonly causes: readonly QueueCause[] }
  | { readonly wait: string; readonly causes: QueueCauses };

/** The one way to say why a queue waits. */
export function waitFor(st: QueueStatus, wait: string, ...causes: QueueCauses): void {
  Object.assign(st, { wait, causes } satisfies QueueWhy);
}

/** It waits for nothing any more: its job runs. */
export function waitForNothing(st: QueueStatus): void {
  Object.assign(st, { wait: null, causes: [] } satisfies QueueWhy);
}

/** What a queue is doing, for the views (F-185-T21). */
export type QueueStatus = QueueWhy & {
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
};
