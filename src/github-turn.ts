import { GITHUB_LIMITS, OutcomeUnknown, type ActionLine } from './executors.ts';

/**
 * B-436-T12: an approved action on GitHub. Its gh calls are child processes that nobody waits for on the event loop, so
 * the nervous process answers every other call meanwhile. Until `start` the action is in line (`ActionLine`): its
 * approval is held and unused, a second press does nothing, a stop means that it never happened, and after a restart
 * the owner is told that it did not run. From `start` on the approval is used, and nothing sends it again.
 */
export interface GithubTurn {
  /** Just before the first change on GitHub. It throws when the action was stopped, or NERV is stopping. */
  start(): void;
  /** One gh call, given the most it may take. After `start`, one that was cut off leaves its outcome unknown. */
  gh(call: (timeoutMs: number) => Promise<string>): Promise<string>;
}

const CALL_MS = 20_000;

/** The actions of one key (a PR, or a coding job) go one at a time, as when each held the event loop. */
const last = new Map<string, Promise<unknown>>();

export async function inGithubTurn<T>(
  key: string,
  line: ActionLine | undefined,
  act: (turn: GithubTurn) => Promise<T>,
  { waitMs, runMs } = GITHUB_LIMITS,
): Promise<T> {
  // A minute more than it may last before `start`: its approval holds until then.
  line?.wait(waitMs + runMs + 60_000);
  const before = last.get(key);
  const mine = (async () => {
    if (before) await inTime(before, waitMs);
    return act(turnUntil(key, line, performance.now() + runMs));
  })();
  const ended = Promise.allSettled([before, mine]);
  last.set(key, ended);
  void ended.then(() => {
    if (last.get(key) === ended) last.delete(key);
  });
  return mine;
}

async function inTime(before: Promise<unknown>, waitMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_, fail) => {
    timer = setTimeout(
      () => fail(new Error('Not started: the action approved before it still runs. Nothing was sent; ask again.')),
      waitMs,
    );
  });
  try {
    await Promise.race([before, tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

function turnUntil(key: string, line: ActionLine | undefined, end: number): GithubTurn {
  let started = false;
  const cutOff = () =>
    started
      ? new OutcomeUnknown(`gh did not answer in time: outcome unknown. Look at ${key} on GitHub before you ask again.`)
      : new Error('Not started: GitHub did not answer in time. Nothing was sent; ask again.');
  return {
    start() {
      if (line && !line.leave())
        throw new Error('Not started: it was stopped before anything was sent to GitHub. Nothing was sent.');
      started = true;
    },
    async gh(call) {
      const left = Math.floor(end - performance.now());
      if (left <= 0) throw cutOff();
      try {
        return await call(Math.min(CALL_MS, left));
      } catch (e) {
        const { killed, signal } = e as { killed?: boolean; signal?: string | null };
        throw killed || signal ? cutOff() : e;
      }
    },
  };
}
