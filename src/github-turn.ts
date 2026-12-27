import { GITHUB_LIMITS, OutcomeUnknown, type ActionLine } from './late-action.ts';

/**
 * B-436-T12: an approved action on GitHub. Its gh calls are child processes that nobody waits for on the event loop, so
 * the nervous process answers every other call meanwhile. Until `start` the action is in line (`ActionLine`): its
 * approval is held and unused, a second press does nothing, a stop means that it never happened, and after a restart
 * the owner is told that it did not run. From `start` on the approval is used, and nothing sends it again.
 */
export interface GithubTurn {
  /** Just before the first change on GitHub. It throws when the action was stopped, or NERV is stopping. */
  start(): void;
  /** Before each further change. It throws when the action was stopped meanwhile. */
  goOn(): void;
  /** One gh call, given the most it may take. After `start`, no answer of GitHub leaves its outcome unknown. */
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
  const left = () => Math.floor(end - performance.now());
  const look = `outcome unknown. Look at ${key} on GitHub before you ask again.`;
  const cutOff = () =>
    started
      ? new OutcomeUnknown(`gh did not answer in time: ${look}`)
      : new Error('Not started: GitHub did not answer in time. Nothing was sent; ask again.');
  return {
    start() {
      if (left() <= 0) throw cutOff();
      if (line && !line.leave())
        throw new Error('Not started: it was stopped before anything was sent to GitHub. Nothing was sent.');
      started = true;
    },
    goOn() {
      if (line && !line.holds()) throw new Error('it was stopped, and nothing more was sent.');
    },
    async gh(call) {
      const ms = Math.min(CALL_MS, left());
      if (ms <= 0) throw cutOff();
      try {
        return await call(ms);
      } catch (e) {
        const { killed, signal } = e as { killed?: boolean; signal?: string | null };
        if (killed || signal) throw cutOff();
        if (started && !answered(e)) throw new OutcomeUnknown(`gh failed while it was sent (${saidBy(e)}): ${look}`);
        throw e;
      }
    },
  };
}

/** What gh said, one line. */
export const saidBy = (e: unknown) =>
  String((e as { stderr?: string }).stderr || (e as Error).message)
    .split('\n')[0]!
    .slice(0, 200);

/** GitHub refused it, or gh never ran: nothing took effect. Any other end, a 408 too, leaves open whether it arrived. */
function answered(e: unknown): boolean {
  const { code, stderr } = e as { code?: unknown; stderr?: string };
  if (stderr === undefined || typeof code === 'string') return true;
  return /\(?HTTP 4(?!08)\d\d\b|^GraphQL: /m.test(stderr);
}
