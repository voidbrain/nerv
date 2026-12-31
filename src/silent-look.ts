/**
 * F-256-T30: a look from outside NERV. The stall watch runs inside the program, so with NERV down, or that watch stopped,
 * nobody is told. This look is run by another base or a timer of the Mac: it reads NERV's database once, says whether NERV
 * did no round for an hour, and starts nothing. Its own last run is kept in one row, which the roles table shows, so the
 * two watch each other. Plain TypeScript.
 */
import { DatabaseSync } from 'node:sqlite';

/** NERV does a round (the scheduler's start or a keeper's reading) every few minutes or hours; none for this long is silence. */
export const SILENT_MS = 3_600_000;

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

/** `nerv silent-look`: opens the base only, never a Store; the exit code is 1 when NERV is silent. */
export function silentLookCommand(databaseFile: string, say: (line: string) => void = console.log): number {
  const db = new DatabaseSync(databaseFile);
  try {
    const look = recordSilentLook(db, new Date());
    say(look.silent ? `NERV is silent: no round since ${look.last ?? 'ever'}` : `NERV did a round at ${look.last}`);
    return look.silent ? 1 : 0;
  } finally {
    db.close();
  }
}
