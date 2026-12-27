/**
 * B-436-T12: what an approved action that answers later shares with the store. A file of its own, importing nothing: the
 * web build reaches it through src/github-actions.ts, and must not reach src/executors.ts (test/web-reach.test.ts).
 */

/** How long an approved action on GitHub waits for those before it, and how long it may take once it runs. */
export const GITHUB_LIMITS = { waitMs: 100_000, runMs: 90_000 };

/** Nobody knows whether the action took effect: it did not answer in time, or stopped before it answered. */
export class OutcomeUnknown extends Error {}

/** B-436-T03: how an approved action that waits before it starts uses its approval. */
export interface ActionLine {
  /** It waits, at most this long: stopping it now means that it never happened. */
  wait(ms: number): void;
  /** It starts now; false when it was stopped, or NERV is stopping: it must not start. */
  leave(): boolean;
  /** Between two things it sends: false when it was stopped meanwhile, or NERV is stopping. */
  holds(): boolean;
  /** What it came to after its time was over and its outcome was called unknown. */
  late(outcome: { result: unknown } | { error: string }): void;
}
