/** F-174-T03: the arithmetic of the terminal windows on the Coding page; Bricks' `bx-window-layout` draws them. */
import type { SavedWindow } from './terminal-view.ts';

export type Place = Pick<SavedWindow, 'x' | 'y' | 'width' | 'height'>;

/** Places are shares of the area; sums of them may be off by this much. */
export const HAIR = 0.001;
const overlap = (a: Place, b: Place): boolean =>
  a.x < b.x + b.width - HAIR &&
  b.x < a.x + a.width - HAIR &&
  a.y < b.y + b.height - HAIR &&
  b.y < a.y + a.height - HAIR;

/** Where a new window fits without moving another: the whole area, or the first free quarter of it. */
export function freeCell(windows: readonly Place[]): Place | undefined {
  if (!windows.length) return { x: 0, y: 0, width: 1, height: 1 };
  return [0, 1, 2, 3]
    .map((i) => ({ x: (i % 2) / 2, y: Math.floor(i / 2) / 2, width: 0.5, height: 0.5 }))
    .find((cell) => !windows.some((w) => overlap(cell, w)));
}

const share = (n: number): number => Math.min(1, Math.max(0, n));

/** The windows at the places the layout reports; what it does not name stays where it is. */
export function placed(windows: readonly SavedWindow[], places: readonly (Place & { id: string })[]): SavedWindow[] {
  return windows.map((w) => {
    const p = places.find(({ id }) => id === w.id);
    return p ? { ...w, x: share(p.x), y: share(p.y), width: share(p.width), height: share(p.height) } : w;
  });
}
