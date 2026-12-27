/**
 * F-174-T45: the stored list of windows has two writers, Coding and a window in its own browser window. Each reads it
 * again just before it writes and changes only what is its own. No Angular imports, so unit tests run it in Node.
 */
import type { SavedWindow } from '../../src/terminal-view.ts';
import type { Session } from './session.ts';

type Asks = Pick<Session, 'request'>;

/** One at a time over all windows of this browser. Only a page on http at another address has no locks. */
const inTurn = <T>(work: () => Promise<T>): Promise<T> =>
  typeof navigator !== 'undefined' && 'locks' in navigator
    ? (navigator.locks.request('nerv-coding-layout', work) as Promise<T>)
    : work();
/** A call inside the lock ends after this time, so a page without an answer holds up no other window. */
const LIMIT_MS = 15_000;

const read = async (session: Asks, init?: RequestInit): Promise<SavedWindow[]> =>
  ((await session.request('terminals/layout', init)) as { windows: SavedWindow[] }).windows;

const write = (session: Asks, windows: readonly SavedWindow[]): Promise<unknown> =>
  session.request('terminals/layout', {
    method: 'PUT',
    body: JSON.stringify({ windows }),
    signal: AbortSignal.timeout(LIMIT_MS),
  });

/** The list once what is being written has arrived. It reads outside the lock: a hidden page waits until it is shown. */
export const readLayout = async (session: Asks): Promise<SavedWindow[]> => {
  await inTurn(async () => {});
  return read(session);
};

/** Its read names a method, so a busy NERV refuses it at once instead of keeping the lock. */
export const changeLayout = (session: Asks, change: (stored: SavedWindow[]) => SavedWindow[]): Promise<unknown> =>
  inTurn(async () =>
    write(session, change(await read(session, { method: 'GET', signal: AbortSignal.timeout(LIMIT_MS) }))),
  );

/** Coding writes its own list; of the windows `theirs` it keeps what is stored. */
export const saveCoding = (session: Asks, mine: SavedWindow[], theirs: readonly string[]): Promise<unknown> =>
  theirs.length
    ? changeLayout(session, (stored) => withStored(mine, stored, theirs))
    : inTurn(() => write(session, mine));

/** `windows` where the terminal of the window `id` is now `to`, which may have been given a window already. */
export function withId(windows: readonly SavedWindow[], id: string, to: string, conversation?: string): SavedWindow[] {
  if (!windows.some((w) => w.id === id)) return [...windows];
  return windows.flatMap((w) => {
    if (w.id === to) return [];
    if (w.id !== id) return w;
    const { conversation: _before, ...rest } = w;
    return { ...rest, id: to, ...(conversation && { conversation }) };
  });
}

/** Coding's windows at Coding's places, where those of `ids` show what is stored of them. */
export const withStored = (
  mine: readonly SavedWindow[],
  stored: readonly SavedWindow[],
  ids: readonly string[],
): SavedWindow[] =>
  mine.map((w) => {
    const kept = ids.includes(w.id) && stored.find((x) => x.id === w.id);
    if (!kept) return w;
    const { state: _theirs, ...rest } = kept;
    const { x, y, width, height, state } = w;
    return { ...rest, x, y, width, height, ...(state && { state }) };
  });
