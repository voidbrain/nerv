// B-591-T02: a coding agent's time limit that runs out once its output was seen. A short limit in milliseconds also
// counted the time the fake agent's Node takes to start, so on a busy Mac nothing was reported before the stop.
import type { CodingJobAgentRunner } from '../../src/coding-job.ts';

/** The limit to give the runner: no test waits for it. */
export const LONG_LIMIT_MS = 3_600_000;

/** Runs `runner`, made with `LONG_LIMIT_MS`; its limit runs out as soon as `ready` says so of the output so far. */
export const limitWhenSeen =
  (runner: CodingJobAgentRunner, ready: (seen: string) => boolean): CodingJobAgentRunner =>
  async (worktree, prompt, signal, onOutput, onMessage) => {
    const real = globalThis.setTimeout;
    let runOut: (() => void) | undefined;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...args: []) => {
      if (runOut || (ms ?? 0) < LONG_LIMIT_MS - 60_000) return real(fn, ms, ...args);
      runOut = fn;
      return real(fn, ms);
    }) as typeof setTimeout;
    let seen = '';
    let over = false;
    try {
      return await runner(
        worktree,
        prompt,
        signal,
        (chunk) => {
          onOutput?.(chunk);
          seen += chunk;
          if (over || !ready(seen)) return;
          over = true;
          runOut!();
        },
        onMessage,
      );
    } finally {
      globalThis.setTimeout = real;
    }
  };
