/**
 * F-174-T03: where each device last had its terminal windows. Only places and folder names: nothing typed or shown.
 * `device` is a paired device's id, or `dashboard` for a dashboard session.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { SavedWindow } from './terminal-view.ts';

export const TERMINAL_LAYOUT_SCHEMA = `
CREATE TABLE IF NOT EXISTS terminal_layouts (
  device TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  saved TEXT NOT NULL
);
`;

/** More than can be open at once: a window whose terminal ended keeps its place until the owner closes it. */
export const MAX_WINDOWS = 16;
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const KEYS = ['folder', 'height', 'id', 'width', 'x', 'y'];

const isWindow = (w: unknown): w is SavedWindow => {
  if (typeof w !== 'object' || w === null || Object.keys(w).sort().join() !== KEYS.join()) return false;
  const { id, folder, x, y, width, height } = w as Record<string, unknown>;
  return (
    typeof id === 'string' &&
    UUID.test(id) &&
    typeof folder === 'string' &&
    folder.length > 0 &&
    folder.length <= 200 &&
    [x, y, width, height].every((n) => typeof n === 'number' && n >= 0 && n <= 1)
  );
};

/** The windows a page sent, or undefined when anything in them is not as it should be. */
export function readWindows(input: unknown): SavedWindow[] | undefined {
  if (!Array.isArray(input) || input.length > MAX_WINDOWS || !input.every(isWindow)) return undefined;
  return new Set(input.map((w) => w.id)).size === input.length ? input : undefined;
}

export function readTerminalLayout(db: DatabaseSync, device: string): SavedWindow[] {
  const row = db.prepare('SELECT windows FROM terminal_layouts WHERE device = ?').get(device);
  return row ? (JSON.parse(String(row.windows)) as SavedWindow[]) : [];
}

/** Replaces the device's layout; an empty one is forgotten. */
export function saveTerminalLayout(db: DatabaseSync, device: string, windows: readonly SavedWindow[]): void {
  if (!windows.length) db.prepare('DELETE FROM terminal_layouts WHERE device = ?').run(device);
  else
    db.prepare(
      `INSERT INTO terminal_layouts (device, windows, saved) VALUES (?, ?, ?)
       ON CONFLICT (device) DO UPDATE SET windows = excluded.windows, saved = excluded.saved`,
    ).run(device, JSON.stringify(windows), new Date().toISOString());
}
