/**
 * F-174-T75: placing new windows and presets in the part of the fixed window area below the panel's controls, with a
 * minimum height per row of windows and a lower-60% fallback when the space below the controls is too small.
 */
import { HAIR, TREE_PLACE, freeCell, isFree, type Place } from '../../src/terminal-windows.ts';

export const MIN_WINDOW_ROW_PX = 240;
export const FALLBACK_BAND_SHARE = 0.6;
export const PLACEMENT_GAP_PX = 8;
export const FULL_BAND: PlacementBand = { y: 0, height: 1 };

export interface PlacementBand {
  y: number;
  height: number;
}

/** Vertical share of the window area available for first placement and presets below `barBottom`. */
export function placementBand(
  areaTop: number,
  areaHeight: number,
  barBottom: number | null,
  rows = 1,
  gap = PLACEMENT_GAP_PX,
): PlacementBand {
  if (barBottom === null || !Number.isFinite(areaTop) || !Number.isFinite(areaHeight) || areaHeight <= 0)
    return FULL_BAND;
  const clearPx = Math.max(0, barBottom + gap - areaTop);
  if (clearPx <= 0) return FULL_BAND;
  const rawY = clearPx / areaHeight;
  const availablePx = areaHeight - clearPx;
  const needPx = Math.max(1, Math.floor(rows)) * MIN_WINDOW_ROW_PX;
  const y = availablePx >= needPx ? Math.min(1, rawY) : Math.min(rawY, 1 - FALLBACK_BAND_SHARE);
  return { y, height: 1 - y };
}

/** Scales a fractional place from `[0, 1]` into the vertical `band`. */
export function inBand<T extends Place>(place: T, band: PlacementBand): T {
  return { ...place, y: band.y + place.y * band.height, height: place.height * band.height };
}

/** How many rows of windows Bricks' `presetLayout` produces for `count` windows. */
export function presetRows(preset: 'one' | 'side' | 'grid', count: number): number {
  const n = Math.max(0, Math.floor(count));
  const cols = preset === 'one' ? 1 : preset === 'side' ? Math.max(n, 1) : Math.min(n, 2) || 1;
  return Math.max(Math.ceil(n / cols), 1);
}

/** First free quarter (or the whole band) inside `band`, ignoring windows that sit outside it. */
export function freeCellInBand(windows: readonly Place[], band: PlacementBand): Place | undefined {
  if (band.height <= 0) return freeCell(windows);
  const scaled = windows
    .map((w) => {
      const top = Math.max(0, (w.y - band.y) / band.height);
      const bottom = Math.min(1, (w.y + w.height - band.y) / band.height);
      return { x: w.x, y: top, width: w.width, height: bottom - top };
    })
    .filter((w) => w.height > HAIR);
  const cell = freeCell(scaled);
  return cell ? inBand(cell, band) : undefined;
}

/**
 * F-174-T100: where a new window opens: in free room, else on top of the others, each a little further. It never moves or
 * resizes one that is there. `files` opens as a column; beside a `tree` that is alone, a window takes the rest.
 */
export function placeNew(
  windows: readonly Place[],
  band: PlacementBand,
  { files = false, tree }: { files?: boolean; tree?: Place } = {},
): Place {
  const column = inBand(TREE_PLACE, band);
  if (files && isFree(column, windows)) return column;
  if (tree && windows.length === 1) {
    const right = tree.x + tree.width;
    if (right <= 0.8) return inBand({ x: right, y: 0, width: 1 - right, height: 1 }, band);
    if (tree.x >= 0.2) return inBand({ x: 0, y: 0, width: tree.x, height: 1 }, band);
  }
  const cell = freeCellInBand(windows, band);
  if (cell) return cell;
  const size = { width: files ? TREE_PLACE.width : 0.5, height: 0.6 };
  const steps = 10;
  const at = (i: number): Place =>
    inBand(
      {
        x: ((1 - size.width) * ((i * 3 + 3) % (steps + 1))) / steps,
        y: ((1 - size.height) * (i % steps)) / steps,
        ...size,
      },
      band,
    );
  let i = 0;
  while (i < 200 && windows.some((w) => Math.abs(w.x - at(i).x) < HAIR && Math.abs(w.y - at(i).y) < HAIR)) i++;
  return at(i);
}
