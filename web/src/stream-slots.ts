/**
 * B-641: a browser holds six requests to one site at a time, over all its tabs and windows. A stream keeps one for as
 * long as it lasts, so with six of them every other press waits without a word. The NERV pages of a browser share these
 * places: three for the jobs' own streams, one for the dashboard's (web/public/dashboard/live.js takes it too). So two
 * requests are left: one for an answer that takes long, as Misato's does, and one for a press.
 */
export const JOB_STREAMS = { name: 'nerv-job-stream', places: 3 };
export const DASHBOARD_STREAMS = { name: 'nerv-dashboard-stream', places: 1 };
export type StreamPlaces = typeof JOB_STREAMS;

/** The part of the browser's Web Locks used here; none on a page that is not served over HTTPS or from this computer. */
export type Locks = Pick<LockManager, 'request'>;
export const pageLocks = (): Locks | undefined => globalThis.navigator?.locks;

const names = ({ name, places }: StreamPlaces): string[] => Array.from({ length: places }, (_, i) => `${name}-${i}`);

/** Runs `read` in a free place; false when there is none now. */
export async function inFreePlace(of: StreamPlaces, read: () => Promise<void>, locks = pageLocks()): Promise<boolean> {
  if (!locks) return read().then(() => true);
  for (const name of names(of)) {
    const ran = await locks.request(name, { ifAvailable: true }, async (lock) => {
      if (lock) await read();
      return !!lock;
    });
    if (ran) return true;
  }
  return false;
}

/** Runs `read` in the first place that gets free; `waits` is told while there is none. Ends unread with `signal`. */
export async function inNextPlace(
  of: StreamPlaces,
  signal: AbortSignal,
  waits: (on: boolean) => void,
  read: () => Promise<void>,
  locks = pageLocks(),
): Promise<void> {
  if (signal.aborted || (await inFreePlace(of, read, locks)) || signal.aborted) return;
  waits(true);
  const others = new AbortController();
  const end = () => others.abort();
  signal.addEventListener('abort', end, { once: true });
  let taken = false;
  try {
    await Promise.all(
      names(of).map((name) =>
        locks!
          .request(name, { signal: others.signal }, async () => {
            if (taken || signal.aborted) return;
            taken = true;
            end();
            waits(false);
            await read();
          })
          .catch((e: unknown) => {
            // Another place was free first, or nobody waits any more.
            if ((e as Error).name !== 'AbortError') throw e;
          }),
      ),
    );
  } finally {
    signal.removeEventListener('abort', end);
    waits(false);
  }
}
