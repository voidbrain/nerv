/**
 * F-174-T03: where each device last had its terminal windows. Only places, folder names and, for the windows of
 * files (F-174-T13), the path of the file or folder: nothing typed or shown.
 * F-174-T12: which of the launch buttons' fixed commands the owner has run once with their own Enter.
 * F-174-T72: ids of open terminals kept until their end reaches the ledger, and opaque
 * notes sent to the standalone terminal host at opening.
 * `device` is a paired device's id, or `dashboard` for a dashboard session.
 */
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './sqlite-transaction.ts';
import { isConversation } from './terminal-conversation.ts';
import type { SavedWindow } from './terminal-view.ts';
import { isTalkPlace, type TalkPlace } from './terminal-talk.ts';
import { HAIR, MAX_FILES, NO_FOLDER } from './terminal-windows.ts';

/** F-174-T73: `unguarded` came later; a terminal from before it has the guard. */
export function terminalLayoutSchema(db: DatabaseSync): void {
  db.exec(TERMINAL_LAYOUT_SCHEMA);
  // As B-444-T12: the look and the ALTER are one write transaction (a second process cannot add the column between them).
  transaction(db, () => {
    const columns = (db.prepare('PRAGMA table_info(terminal_open)').all() as { name: string }[]).map((c) => c.name);
    if (!columns.includes('unguarded'))
      db.exec('ALTER TABLE terminal_open ADD COLUMN unguarded INTEGER NOT NULL DEFAULT 0');
  });
}

const TERMINAL_LAYOUT_SCHEMA = `
CREATE TABLE IF NOT EXISTS terminal_layouts (
  device TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  saved TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS terminal_commands (
  line TEXT PRIMARY KEY,
  first_run TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS terminal_open (
  id TEXT PRIMARY KEY,
  sortie_id TEXT NOT NULL,
  folder TEXT NOT NULL,
  device TEXT NOT NULL,
  started TEXT NOT NULL,
  mains TEXT NOT NULL,
  label TEXT NOT NULL,
  ended INTEGER NOT NULL DEFAULT 0
);
`;

/** More than can be open at once: a window whose terminal ended keeps its place until the owner closes it. */
export const MAX_WINDOWS = 48;
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const KEYS = ['folder', 'height', 'id', 'width', 'x', 'y'];

const isShare = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
const isWindow = (w: unknown): w is SavedWindow => {
  if (typeof w !== 'object' || w === null) return false;
  const { agent, conversation, host, show, path, within, state, ...rest } = w as Record<string, unknown>;
  // F-174-T25: the label of a saved SSH host, shown in the header of a window whose terminal has ended.
  if ('host' in w && !(typeof host === 'string' && host.length > 0 && host.length <= 100 && !/\p{Cc}/u.test(host)))
    return false;
  if ('host' in w && ('show' in w || 'agent' in w)) return false;
  if ('show' in w ? 'agent' in w || !['files', 'file', 'database', 'git'].includes(show as string) : 'path' in w)
    return false;
  if (show === 'git' && 'path' in w) return false;
  if (show === 'file' && !('path' in w)) return false;
  if (show === 'files' && rest.folder === NO_FOLDER && 'path' in w) return false;
  if ('state' in w && state !== 'minimized' && state !== 'maximized') return false;
  if ('within' in w && ('show' in w || 'host' in w || 'agent' in w)) return false;
  if ('within' in w && !(typeof within === 'string' && within.length > 0 && within.length <= 4096)) return false;
  if ('path' in w && !(typeof path === 'string' && path.length > 0 && path.length <= 4096)) return false;
  if ('agent' in w && !(typeof agent === 'string' && /^[a-z]{1,20}$/.test(agent))) return false;
  // Only with an agent that takes one, and in that agent's own form.
  if ('conversation' in w && !isConversation(String(agent), conversation)) return false;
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
  if (input.filter((w) => w.state === 'maximized').length > 1) return undefined;
  if (input.filter((w) => w.show === 'files').length > MAX_FILES) return undefined;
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

/** F-174-T68: deletes the layouts of devices that are no longer paired; the dashboard's stays. */
export function forgetUnpairedLayouts(db: DatabaseSync, paired: readonly string[]): void {
  db.prepare(
    `DELETE FROM terminal_layouts WHERE device <> 'dashboard' AND device NOT IN (SELECT value FROM json_each(?))`,
  ).run(JSON.stringify(paired));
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

/** F-174-T72: an open terminal recorded in SQLite before opening so crashes leave none unknown or unclosed. */
export interface OpenTerminalRecord {
  id: string;
  sortieId: string;
  folder: string;
  device: string;
  started: string;
  mains: Record<string, string>;
  /** What the owner calls it: the agent and the folder. */
  label: string;
  /** F-174-T73: opened without the guard. Kept here and not in the host's note, which is the host's word. */
  unguarded?: true;
  /** Its end is in the ledger; the host still has to hear that, or a second end would be written for it. */
  ended?: true;
}

/** F-174-T72: metadata passed as an opaque note to the standalone terminal host at opening (<= 16 KB). */
export interface TerminalNote {
  folder: string;
  within?: string;
  label: string;
  path: string;
  agent?: string;
  /** F-174-T51: the ID of the agent's conversation. */
  conversation?: string;
  /** F-174-T25: the label of the saved SSH host it runs on; none runs on this Mac. */
  host?: string;
  device: string;
  started: string;
  sortieId: string;
  mains: Record<string, string>;
  /** F-174-T41: the channel of an agent window, in the host's memory only. */
  talk?: TalkPlace;
}

export function encodeNote(note: TerminalNote): string {
  return JSON.stringify(note);
}

export function parseNote(text: string): TerminalNote | undefined {
  if (!text) return undefined;
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    if (
      typeof v.folder !== 'string' ||
      typeof v.label !== 'string' ||
      typeof v.path !== 'string' ||
      typeof v.device !== 'string' ||
      typeof v.started !== 'string' ||
      typeof v.sortieId !== 'string'
    )
      return undefined;
    if (v.agent !== undefined && typeof v.agent !== 'string') return undefined;
    if (v.within !== undefined && typeof v.within !== 'string') return undefined;
    if (v.host !== undefined && typeof v.host !== 'string') return undefined;
    const rawMains = v.mains;
    const mains: Record<string, string> = {};
    if (rawMains && typeof rawMains === 'object' && !Array.isArray(rawMains)) {
      for (const [k, sha] of Object.entries(rawMains)) {
        if (typeof sha === 'string') mains[k] = sha;
      }
    }
    return {
      folder: v.folder,
      ...(v.within !== undefined ? { within: v.within } : {}),
      label: v.label,
      path: v.path,
      ...(v.agent !== undefined ? { agent: v.agent } : {}),
      ...(isConversation(String(v.agent), v.conversation) && { conversation: v.conversation }),
      ...(v.host !== undefined ? { host: v.host } : {}),
      device: v.device,
      started: v.started,
      sortieId: v.sortieId,
      mains,
      ...(isTalkPlace(v.talk) && { talk: { at: v.talk.at, secret: v.talk.secret } }),
    };
  } catch {
    return undefined;
  }
}

export function listOpenTerminals(db: DatabaseSync): OpenTerminalRecord[] {
  return (
    db
      .prepare(
        `SELECT id, sortie_id, folder, device, started, mains, label, ended, unguarded
         FROM terminal_open ORDER BY started, id`,
      )
      .all() as {
      id: string;
      sortie_id: string;
      folder: string;
      device: string;
      started: string;
      mains: string;
      label: string;
      ended: number;
      unguarded: number;
    }[]
  ).map((row) => ({
    id: row.id,
    sortieId: row.sortie_id,
    folder: row.folder,
    device: row.device,
    started: row.started,
    mains: JSON.parse(row.mains) as Record<string, string>,
    label: row.label,
    ...(row.unguarded && { unguarded: true as const }),
    ...(row.ended && { ended: true as const }),
  }));
}

export function saveOpenTerminal(db: DatabaseSync, entry: OpenTerminalRecord): void {
  if (!UUID.test(entry.id)) throw new Error('Invalid terminal id.');
  db.prepare(
    `INSERT OR REPLACE INTO terminal_open (id, sortie_id, folder, device, started, mains, label, unguarded)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.id,
    entry.sortieId,
    entry.folder,
    entry.device,
    entry.started,
    JSON.stringify(entry.mains),
    entry.label,
    entry.unguarded ? 1 : 0,
  );
}

/** Called in the same transaction as the ledger's end, so an exit handed over twice is written once. */
export function endOpenTerminal(db: DatabaseSync, id: string): void {
  db.prepare('UPDATE terminal_open SET ended = 1 WHERE id = ?').run(id);
}

export function forgetOpenTerminal(db: DatabaseSync, id: string): void {
  db.prepare('DELETE FROM terminal_open WHERE id = ?').run(id);
}
