/**
 * F-174-T03: where each device last had its terminal windows. Only places, folder names and, for the file
 * window (F-174-T13), its file's path: nothing typed or shown.
 * F-174-T12: which of the launch buttons' fixed commands the owner has run once with their own Enter.
 * `device` is a paired device's id, or `dashboard` for a dashboard session.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { SavedWindow } from './terminal-view.ts';
import { HAIR } from './terminal-windows.ts';

export const TERMINAL_LAYOUT_SCHEMA = `
CREATE TABLE IF NOT EXISTS terminal_layouts (
  device TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  saved TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS terminal_commands (
  line TEXT PRIMARY KEY,
  first_run TEXT NOT NULL
);
`;

/** More than can be open at once: a window whose terminal ended keeps its place until the owner closes it. */
export const MAX_WINDOWS = 48;
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const KEYS = ['folder', 'height', 'id', 'width', 'x', 'y'];

const isShare = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
const isWindow = (w: unknown): w is SavedWindow => {
  if (typeof w !== 'object' || w === null) return false;
  const { agent, show, path, ...rest } = w as Record<string, unknown>;
  if ('show' in w ? 'agent' in w || (show !== 'files' && show !== 'file') : 'path' in w) return false;
  if ((show === 'file') !== 'path' in w) return false;
  if ('path' in w && !(typeof path === 'string' && path.length > 0 && path.length <= 4096)) return false;
  if ('agent' in w && !(typeof agent === 'string' && /^[a-z]{1,20}$/.test(agent))) return false;
  if (Object.keys(rest).sort().join() !== KEYS.join()) return false;
  const { id, folder, x, y, width, height } = rest;
  return (
    typeof id === 'string' &&
    UUID.test(id) &&
    typeof folder === 'string' &&
    folder.length > 0 &&
    folder.length <= 200 &&
    isShare(x) &&
    isShare(y) &&
    isShare(width) &&
    isShare(height) &&
    x + width <= 1 + HAIR &&
    y + height <= 1 + HAIR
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

export const usedCommands = (db: DatabaseSync): string[] =>
  db
    .prepare('SELECT line FROM terminal_commands ORDER BY line')
    .all()
    .map((row) => String(row.line));

export function useCommand(db: DatabaseSync, line: string): void {
  db.prepare('INSERT OR IGNORE INTO terminal_commands (line, first_run) VALUES (?, ?)').run(
    line,
    new Date().toISOString(),
  );
}
