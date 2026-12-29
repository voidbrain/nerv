/**
 * F-174-T46: which set of screens the page is on, and what a layout kept for a set changes in the windows that are open.
 * No Angular imports, so unit tests run it in Node.
 */
import type { SavedWindow } from '../../src/terminal-view.ts';

/** What a page may read without a permission; `isExtended` is Chrome's, on https and on this Mac's own address. */
export interface ScreenLike {
  readonly width: number;
  readonly height: number;
  readonly isExtended?: boolean;
}

/**
 * The size of the screen the page is on, and whether there are others: their sizes need a permission, so they are not
 * asked for. Never the size of the browser window or its zoom. Two screens of one size count as one.
 */
export const screenSet = (of: ScreenLike | undefined = globalThis.screen): string =>
  of ? `${Math.round(of.width)}x${Math.round(of.height)}${of.isExtended ? '-extended' : ''}` : '';

/** The open windows at the places kept for the set the page is on now. None opens or closes. */
export function atKeptPlaces(mine: readonly SavedWindow[], kept: readonly SavedWindow[]): SavedWindow[] {
  const full = kept.some((k) => k.state === 'maximized' && mine.some((w) => w.id === k.id));
  return mine.map((w) => {
    const { state: _state, ...rest } = w;
    const k = kept.find((x) => x.id === w.id);
    if (!k) return full && w.state === 'maximized' ? rest : w;
    const { x, y, width, height, state } = k;
    return { ...rest, x, y, width, height, ...(state && { state }) };
  });
}

/** Marks the windows that are `away` in their own browser window; the mark goes when one that `was` comes back. */
export function withOwn(windows: SavedWindow[], away: ReadonlySet<string>, was: ReadonlySet<string>): SavedWindow[] {
  if (!windows.some((w) => (away.has(w.id) ? !w.own : w.own && was.has(w.id)))) return windows;
  return windows.map((w) => {
    if (away.has(w.id)) return { ...w, own: true };
    const { own: _own, ...rest } = w;
    return was.has(w.id) ? rest : w;
  });
}
