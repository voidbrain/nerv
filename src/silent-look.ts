/**
 * F-256-T30: a look from outside NERV. The stall watch runs inside the program, so with NERV down, or that watch stopped,
 * nobody is told. This look is run by a timer of the Mac (src/service.ts) or another base: it reads NERV's database once,
 * says whether NERV did no round for an hour, and starts nothing. Its own last run is kept in one row, which the roles
 * table shows, so the two watch each other. Plain TypeScript.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** NERV does a round (the scheduler's start or a keeper's reading) every few minutes or hours; none for this long is silence. */
export const SILENT_MS = 3_600_000;

/** The reason the roles table shows, in both languages of the owner. */
export const SILENT_WHY = 'NERV did no round for an hour / NERV non ha fatto nessun giro per un’ora';

export interface SilentLook {
  silent: boolean;
  /** The newest round of the scheduler or of a keeper; null when the base never did one. */
  last: string | null;
}

const hasTable = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
const newest = (db: DatabaseSync, table: string, sql: string): string | null =>
  hasTable(db, table) ? ((db.prepare(sql).get() as { at: string | null }).at ?? null) : null;

/** Reads only: when the last round was, and whether that is more than an hour ago. */
export function silentLook(db: DatabaseSync, now: Date): SilentLook {
  const last =
    [
      newest(db, 'schedule_runs', "SELECT max(created) AS at FROM schedule_runs WHERE state <> 'skipped'"),
      newest(db, 'keeper_readings', 'SELECT max(at) AS at FROM keeper_readings'),
    ]
      .flatMap((at) => at ?? [])
      .sort()
      .at(-1) ?? null;
  return { silent: last === null || now.getTime() - Date.parse(last) > SILENT_MS, last };
}

/** Does the look and keeps its own run, the one row the roles table reads (src/role-times.ts). */
export function recordSilentLook(db: DatabaseSync, now: Date): SilentLook {
  const look = silentLook(db, now);
  db.exec(
    'CREATE TABLE IF NOT EXISTS silent_looks(id INTEGER PRIMARY KEY CHECK(id = 1),at TEXT NOT NULL,silent INTEGER NOT NULL,last TEXT)',
  );
  db.prepare(
    'INSERT INTO silent_looks(id,at,silent,last) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, silent = excluded.silent, last = excluded.last',
  ).run(now.toISOString(), look.silent ? 1 : 0, look.last);
  return look;
}

/** A message of the Mac itself, since an exit code tells nobody. Only on macOS; a failure to show it is not an error. */
export function macNotice(text: string, platform: string = process.platform): void {
  if (platform !== 'darwin') return;
  spawnSync('/usr/bin/osascript', ['-e', `display notification ${JSON.stringify(text)} with title "NERV"`], {
    stdio: 'ignore',
  });
}

/**
 * `nerv silent-look`: opens the base only, never a Store; the exit code is 1 when NERV is silent. A base that is not there
 * is silent too, and the look never makes one. `notify` is the Mac's message, sent when NERV is silent.
 */
export function silentLookCommand(
  databaseFile: string,
  say: (line: string) => void = console.log,
  notify: (text: string) => void = (text) => macNotice(text),
): number {
  let line: string;
  let silent: boolean;
  if (!existsSync(databaseFile)) {
    line = 'NERV is silent: no base, no round since ever';
    silent = true;
  } else {
    const db = new DatabaseSync(databaseFile);
    try {
      const look = recordSilentLook(db, new Date());
      silent = look.silent;
      line = silent ? `NERV is silent: no round since ${look.last ?? 'ever'}` : `NERV did a round at ${look.last}`;
    } finally {
      db.close();
    }
  }
  say(line);
  if (silent) notify(`${line}\n${SILENT_WHY}`);
  return silent ? 1 : 0;
}
