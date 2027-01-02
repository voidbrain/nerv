/**
 * The timers of NERV's roles: stalled work (F-191), the project keepers (F-256-T12), the lander, the reviews, the updater.
 * An error out of a timer ends the whole service, so a look that fails, as one that reads a config.json somebody is
 * writing, is said and the next one comes (test/role-timers.test.ts). One that hangs is said too (F-256-T37).
 */

/** Longer than the longest look: the updater's, which builds an app (15 minutes), copies it (5) and starts it. */
const LIMIT_MINUTES = 30;

const guarded = async (name: string, look: () => unknown): Promise<void> => {
  const late = () => console.error(`${name} has not ended after ${LIMIT_MINUTES} minutes.`);
  const limit = setTimeout(late, LIMIT_MINUTES * 60_000).unref();
  try {
    await look();
  } catch (e) {
    console.error(`${name} failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(limit);
  }
};

/** Runs `round` every `everyMs`, one at a time: a slow one skips those that fall due meanwhile, and past its limit is said. */
export function rounds(name: string, round: () => unknown, everyMs: number): NodeJS.Timeout {
  let busy = false;
  return setInterval(() => {
    if (busy) return;
    busy = true;
    void guarded(name, round).finally(() => {
      busy = false;
    });
  }, everyMs);
}

/** Runs `look` once, after `ms`. */
export const later = (name: string, look: () => unknown, ms: number): NodeJS.Timeout =>
  setTimeout(() => void guarded(name, look), ms);

/** Runs `look` once, on the next turn. */
export const soon = (name: string, look: () => unknown): void => void setImmediate(() => void guarded(name, look));

/** One tick of each, over only when all are: one that fails neither stops the others nor lets them start twice. */
export async function ticks(watches: readonly { tick(): Promise<void> }[]): Promise<void> {
  const failed = (await Promise.allSettled(watches.map((w) => w.tick()))).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

/** Whether this base watches: it is the active main (F-191-T17), or nobody said which base is (no `authority`). */
export async function watchesHere(
  authority: (() => boolean) | undefined,
  mainBase: () => Promise<{ self: boolean; online: boolean } | undefined>,
): Promise<boolean> {
  if (!authority) return true;
  if (!authority()) return false;
  // A base with no coordinator state of its own keeps quiet while another base is the main one and online, as Telegram.
  const main = await mainBase();
  return !main || main.self || !main.online;
}
