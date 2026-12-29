/** F-174-T03: the arithmetic of the terminal windows on the Coding page; Bricks' `bx-window-layout` draws them. */
import type { SavedWindow } from './terminal-view.ts';

export type Place = Pick<SavedWindow, 'x' | 'y' | 'width' | 'height'>;

/**
 * The windows that are no terminals have fixed ids. F-174-T31: up to eight Files windows, each with a file window of its
 * own; the first pair has the ids it had when there was one.
 */
export const MAX_FILES = 8;
const fixedId = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const FILES_IDS: readonly string[] = Array.from({ length: MAX_FILES }, (_, i) => fixedId(i ? 10 + i : 1));
export const DATABASE_ID = fixedId(3);
export const GIT_ID = fixedId(4);
/** Where a file picked in the Files window `id` shows. */
export const fileWindowOf = (id: string): string => {
  const i = FILES_IDS.indexOf(id);
  return fixedId(i ? 20 + i : 2);
};
/** The `folder` of a Files window in which none was opened. */
export const NO_FOLDER = 'files';
/** The `folder` of a Git window while the owner has not picked a project. */
export const NO_PROJECT = 'git';
/** F-174-T26: the label of the saved SSH host a place is on; undefined on this Mac. */
export const hostOf = (place: string): string | undefined => (place.startsWith('ssh:') ? place.slice(4) : undefined);

/** F-174-T31: a minimized window keeps its place and takes no room there. */
export const onScreen = (windows: readonly SavedWindow[]): SavedWindow[] =>
  windows.filter((w) => w.state !== 'minimized');
/** `windows` with those on screen as they stand in `shown`, in the order they had; what is new comes last. */
export const withAway = (windows: readonly SavedWindow[], shown: readonly SavedWindow[]): SavedWindow[] => [
  ...windows.flatMap((w) => (w.state === 'minimized' ? w : (shown.find((x) => x.id === w.id) ?? []))),
  ...shown.filter((x) => !windows.some((w) => w.id === x.id)),
];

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

/** F-174-T13: the tree of files opens as a column at the left; what is there keeps its arrangement in the rest. */
const TREE = 1 / 3;
export const besideTree = (windows: readonly SavedWindow[]): SavedWindow[] =>
  windows.map((w) => ({ ...w, x: TREE + w.x * (1 - TREE), width: w.width * (1 - TREE) }));
export const TREE_PLACE: Place = { x: 0, y: 0, width: TREE, height: 1 };

/**
 * Where a window opens while the tree is there, with the windows as they stand then: beside a tree that is alone, else in
 * the half of the largest other one. The tree itself stays where the owner put it. Undefined when that gets too small.
 */
export function placeBesideTree(
  windows: readonly SavedWindow[],
  tree: string,
): { windows: SavedWindow[]; place: Place } | undefined {
  const at = windows.find((w) => w.id === tree)!;
  const others = windows.filter((w) => w !== at);
  if (!others.length) {
    const right = at.x + at.width;
    if (right <= 0.8) return { windows: [at], place: { x: right, y: 0, width: 1 - right, height: 1 } };
    if (at.x >= 0.2) return { windows: [at], place: { x: 0, y: 0, width: at.x, height: 1 } };
    return { windows: [{ ...at, ...TREE_PLACE }], place: { x: TREE, y: 0, width: 1 - TREE, height: 1 } };
  }
  const largest = others.reduce((a, b) => (b.width * b.height > a.width * a.height + HAIR ? b : a));
  // The area is about half as wide again as it is high.
  const across = largest.width * 1.5 > largest.height + HAIR;
  const half = across ? { ...largest, width: largest.width / 2 } : { ...largest, height: largest.height / 2 };
  if (half.width < 0.2 || half.height < 0.2) return undefined;
  const { x, y, width, height } = half;
  return {
    windows: windows.map((w) => (w === largest ? half : w)),
    place: { x: across ? x + width : x, y: across ? y : y + height, width, height },
  };
}

const share = (n: number): number => Math.min(1, Math.max(0, n));

/** The windows at the places the layout reports; what it does not name stays where it is. */
export function placed(windows: readonly SavedWindow[], places: readonly (Place & { id: string })[]): SavedWindow[] {
  return windows.map((w) => {
    const p = places.find(({ id }) => id === w.id);
    if (!p) return w;
    const x = share(p.x);
    const y = share(p.y);
    // Bricks lets a dropped window stand up to half a pixel past the edge; the base refuses one outside the area.
    return { ...w, x, y, width: Math.min(share(p.width), 1 - x), height: Math.min(share(p.height), 1 - y) };
  });
}
