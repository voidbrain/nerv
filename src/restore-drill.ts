/**
 * F-136-T02, F-256-T19: the restore drill. The newest backup of a data folder is put back into a new, empty temporary
 * folder, read there and compared with the backup, which is only read; the folder goes when the drill ends. What it
 * found is kept in the data home with the check sum of the backup, so that code can check again that the drill was of
 * that very backup (`drillHolds`). A backup nobody put back is never called good. Plain TypeScript.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { readApps } from './apps.ts';
import { snapshotDates, snapshotDir } from './snapshots.ts';

export const DRILLS_FILE = 'restore-drills.json';
/** How often a restore is tried when `backup.drillDays` says nothing: the keeper of the machine looks once a month. */
export const DRILL_DAYS = 30;
/** The folder name under which the owner's restore of an encrypted copy is kept. */
export const OFF_HOST = 'copy';
const DAY_MS = 86_400_000;

export interface Backup {
  /** Its file or folder. */
  path: string;
  at: string;
  bytes: number;
}
export interface DataFolder {
  /** `nerv`, or the id of a registered app. */
  id: string;
  name: string;
  newest: Backup | null;
  /** Something in the data changed after the newest backup; for NERV itself always. */
  changed: boolean;
}
export interface Drill {
  folder: string;
  /** The backup's name, without its place. */
  backup: string;
  at: string;
  bytes: number;
  /** Of every file of the backup, by name and content. */
  sum: string;
  tables: number;
  rows: number;
  /** Why it failed; absent when what came back is what was kept. */
  failed?: string;
}

/** Writes a restored database where none is, checks it, and lets no queue of it start without a new Save. */
export function placeRestored(dbPath: string, plain: Buffer): void {
  writeFileSync(dbPath, plain, { mode: 0o600, flag: 'wx' });
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let ok: boolean;
  try {
    ok = db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok';
  } finally {
    db.close();
  }
  if (!ok) {
    rmSync(dbPath, { force: true });
    throw new Error('The restored copy failed its integrity check; nothing was kept.');
  }
  // F-268-T03: a queue in an older copy may have been saved for another agent since: it waits for the owner's
  // Save. Refused, not ended: an ended grant still covers its jobs' PRs.
  const restored = new DatabaseSync(dbPath);
  try {
    if (restored.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'queue_standing'").get())
      restored.exec(
        "UPDATE queue_standing SET state = 'refused', reason = 'the database was restored from a copy' WHERE state IN ('proposed', 'approved')",
      );
  } finally {
    restored.close();
  }
}

const isDatabase = (path: string) => /\.(sqlite|db)$/.test(path);
/** Each file of a backup: itself, or all that is in its folder. */
function filesOf(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

/** A database file is whole when it is as long as its own first page says: a copy cut short is not. */
function wholeDatabase(path: string): boolean {
  const head = Buffer.alloc(100);
  const fd = openSync(path, 'r');
  try {
    if (readSync(fd, head, 0, 100, 0) !== 100) return false;
  } finally {
    closeSync(fd);
  }
  const page = head.readUInt16BE(16) === 1 ? 65536 : head.readUInt16BE(16);
  return head.toString('latin1', 0, 15) === 'SQLite format 3' && page * head.readUInt32BE(28) === statSync(path).size;
}

/** The backup at a path, when it holds something and its databases are whole; null otherwise. */
export function goodBackup(path: string): Backup | null {
  try {
    const files = filesOf(path);
    const bytes = files.reduce((n, f) => n + statSync(f).size, 0);
    if (!bytes || files.some((f) => isDatabase(f) && !wholeDatabase(f))) return null;
    return { path, at: statSync(path).mtime.toISOString(), bytes };
  } catch {
    return null;
  }
}

function newestIn(places: readonly string[]): Backup | null {
  const all = places.flatMap((place) =>
    existsSync(place)
      ? readdirSync(place)
          .filter((n) => !n.startsWith('.') && !n.endsWith('.new'))
          .map((n) => join(place, n))
      : [],
  );
  const by = all.map((path) => ({ path, at: statSync(path).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const { path } of by) {
    const good = goodBackup(path);
    if (good) return good;
  }
  return null;
}

/** NERV's data and that of each registered app that keeps some in its own folder, with the newest good backup. */
export function dataFolders(home: string, userHome = homedir()): DataFolder[] {
  const dir = snapshotDir(home);
  const own = snapshotDates(dir)
    .map((date) => goodBackup(join(dir, `nerv-${date}.sqlite`)))
    .find((b) => b);
  const out: DataFolder[] = [{ id: 'nerv', name: 'NERV', newest: own ?? null, changed: true }];
  for (const app of readApps(home).values()) {
    if (app.kind !== 'mac') continue;
    const base = join(userHome, `.${app.id}`);
    const data = join(base, 'data');
    if (!existsSync(data)) continue;
    const kept = join(data, 'snapshots');
    const files = filesOf(data).filter((f) => relative(kept, f).startsWith('..'));
    if (!files.length) continue;
    const newest = newestIn([join(base, 'backups'), join(base, 'snapshots'), kept]);
    // In whole milliseconds, as the backup's own time is kept.
    const last = Math.floor(Math.max(...files.map((f) => statSync(f).mtimeMs)));
    out.push({ id: app.id, name: app.app.name, newest, changed: !newest || last > Date.parse(newest.at) });
  }
  return out;
}

const sumOf = (path: string): string => {
  const sum = createHash('sha256');
  for (const f of filesOf(path))
    sum.update(relative(path, f) + '\0').update(createHash('sha256').update(readFileSync(f)).digest());
  return sum.digest('hex');
};

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** Every table with its number of rows. `immutable`: SQLite writes nothing beside the file, whatever its journal. */
function counts(path: string): Map<string, number> {
  const url = pathToFileURL(path);
  url.search = '?immutable=1';
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
      name: string;
    }[];
    return new Map(
      tables.map(({ name }) => [
        name,
        Number((db.prepare(`SELECT count(*) AS n FROM ${quote(name)}`).get() as { n: number }).n),
      ]),
    );
  } finally {
    db.close();
  }
}

/** Puts one backup back into a new empty folder under `temp`, compares, and removes that folder again. */
export function tryRestore(folder: string, backup: string, now: Date, temp = tmpdir()): Drill {
  const drill: Drill = {
    folder,
    backup: basename(backup),
    at: now.toISOString(),
    bytes: 0,
    sum: '',
    tables: 0,
    rows: 0,
  };
  let room: string | undefined;
  try {
    drill.sum = sumOf(backup);
    room = mkdtempSync(join(temp, 'nerv-restore-drill-'));
    chmodSync(room, 0o700);
    const single = !statSync(backup).isDirectory();
    for (const file of filesOf(backup)) {
      const to = join(room, single ? basename(file) : relative(backup, file));
      mkdirSync(join(to, '..'), { recursive: true, mode: 0o700 });
      drill.bytes += statSync(file).size;
      // The same steps as a restore by hand: it never overwrites, and checks the database it put back.
      if (isDatabase(file)) {
        placeRestored(to, readFileSync(file));
        const [kept, back] = [counts(file), counts(to)];
        if (kept.size !== back.size || [...kept].some(([t, n]) => back.get(t) !== n))
          throw new Error('What came back is not what was kept.');
        drill.tables += kept.size;
        drill.rows += [...kept.values()].reduce((n, x) => n + x, 0);
      } else {
        copyFileSync(file, to);
        if (!readFileSync(file).equals(readFileSync(to))) throw new Error('What came back is not what was kept.');
      }
    }
    if (!drill.bytes) throw new Error('The backup is empty.');
    if (sumOf(backup) !== drill.sum) throw new Error('The backup changed while it was read.');
  } catch (e) {
    drill.failed = (e instanceof Error ? e.message : String(e))
      .split('\n')[0]!
      .replaceAll(backup, drill.backup)
      .slice(0, 200);
  } finally {
    if (room) rmSync(room, { recursive: true, force: true });
  }
  return drill;
}

const isDrill = (v: unknown): v is Drill => {
  const d = v as Partial<Drill> | null;
  return (
    typeof d?.folder === 'string' &&
    typeof d.backup === 'string' &&
    typeof d.at === 'string' &&
    Number.isFinite(Date.parse(d.at)) &&
    typeof d.sum === 'string'
  );
};
/** The last drill of each data folder; a file that cannot be read holds none. */
export function readDrills(home: string): Drill[] {
  try {
    const v = JSON.parse(readFileSync(join(home, DRILLS_FILE), 'utf8')) as unknown;
    return Array.isArray(v) ? v.filter(isDrill) : [];
  } catch {
    return [];
  }
}
export function keepDrill(home: string, drill: Drill): void {
  const path = join(home, DRILLS_FILE);
  const all = [...readDrills(home).filter((d) => d.folder !== drill.folder), drill];
  writeFileSync(path + '.tmp', JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

/** Whether the backup of a drill is still there, byte for byte: only then can anybody check that it was tried. */
export function drillHolds(drill: Drill, folder: DataFolder): boolean {
  if (!folder.newest) return false;
  const path = join(folder.newest.path, '..', drill.backup);
  try {
    return existsSync(path) && sumOf(path) === drill.sum;
  } catch {
    return false;
  }
}

/** Why a backup is not known to come back, or null: never tried, failed, older than `days`, or nobody can check it. */
export function drillTrouble(folder: DataFolder, drill: Drill | undefined, days: number, now: Date): string | null {
  if (!drill) return 'nobody has put it back yet';
  if (drill.failed) return `the last try failed: ${drill.failed}`;
  if (now.getTime() - Date.parse(drill.at) > days * DAY_MS) return `the last try was on ${drill.at.slice(0, 10)}`;
  return drillHolds(drill, folder) ? null : 'the backup that was tried is gone, so nobody can check it again';
}
/** One that failed is tried again a day later, not every hour. */
export function drillDue(folder: DataFolder, drill: Drill | undefined, days: number, now: Date): boolean {
  if (!folder.newest || (drill?.failed && now.getTime() - Date.parse(drill.at) < DAY_MS)) return false;
  return drillTrouble(folder, drill, days, now) !== null;
}

/** Tries every restore that is due (`all`: each of them), and keeps what each found. */
export function runDrills(home: string, o: { days: number; all?: boolean; now?: Date; userHome?: string }): Drill[] {
  const now = o.now ?? new Date();
  const known = readDrills(home);
  return dataFolders(home, o.userHome)
    .filter(
      (f) =>
        f.newest &&
        (o.all ||
          drillDue(
            f,
            known.find((d) => d.folder === f.id),
            o.days,
            now,
          )),
    )
    .map((f) => {
      const drill = tryRestore(f.id, f.newest!.path, now);
      keepDrill(home, drill);
      return drill;
    });
}
