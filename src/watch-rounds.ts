/** The rounds of the watches only the active main base runs: stalled work (F-191) and the project keepers (F-256-T12). */

/** Runs `round` every `everyMs`, one at a time: a slow one skips those that fall due meanwhile. */
export function rounds(name: string, round: () => Promise<unknown>, everyMs: number): NodeJS.Timeout {
  let busy = false;
  return setInterval(() => {
    if (busy) return;
    busy = true;
    void round()
      .catch((e) => console.error(`${name} failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        busy = false;
      });
  }, everyMs);
}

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
