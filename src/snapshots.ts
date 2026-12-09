import { backup, DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { briefDue } from './brief.ts';
import { copyDates, encryptBackup, writeCopy, COPY_KEEP, type BackupConfig } from './offhost.ts';

/**
 * F-062-T02: nightly consistent snapshots of the base database. The owner chose one snapshot a night (up to 24 h of
 * data may be lost) in F-062-T01. SQLite's online backup copies a consistent state while the service keeps writing;
 * each copy passes an integrity check before it replaces the partial file. Encrypted off-host copies (F-062-T03) are
 * written from the newest snapshot to each configured folder.
 */
export const SNAPSHOT_AT = '03:30';
export const SNAPSHOT_KEEP = 7;
/** B-162-T03: below this much free space on the data home's disk the snapshot waits and the owner is told. */
export const LOW_DISK_BYTES = 1024 ** 3;
const NAME = /^nerv-(\d{4}-\d{2}-\d{2})\.sqlite$/;

export const snapshotDir = (home: string) => join(home, 'snapshots');

function syncPath(path: string, mode: 'r' | 'r+') {
  const fd = openSync(path, mode);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Snapshot dates on disk, newest first. The files are the checkpoint, so a restart neither repeats nor skips a night. */
export function snapshotDates(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((f) => NAME.exec(f)?.[1])
    .filter((d): d is string => !!d)
    .sort()
    .reverse();
}

/** Takes one snapshot for `date`, verifies it, then keeps only the newest `keep`. Returns the file name and size. */
export async function takeSnapshot(
  database: string,
  dir: string,
  date: string,
  keep = SNAPSHOT_KEEP,
): Promise<{ file: string; bytes: number }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error('Invalid snapshot date.');
  if (!existsSync(database)) throw Error('Database not found.');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = `nerv-${date}.sqlite`,
    partial = join(dir, file + '.partial');
  rmSync(partial, { force: true });
  try {
    const source = new DatabaseSync(database, { readOnly: true });
    try {
      await backup(source, partial);
    } finally {
      source.close();
    }
    // The copy inherits the live database's WAL mode; fold it into one self-contained file before it is verified and
    // renamed, so no committed page is left behind in a -wal file.
    const check = new DatabaseSync(partial);
    try {
      check.exec('PRAGMA journal_mode = DELETE');
      if (check.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
        throw Error('Snapshot failed its integrity check.');
    } finally {
      check.close();
    }
    chmodSync(partial, 0o600);
    syncPath(partial, 'r+');
    renameSync(partial, join(dir, file));
    // Windows cannot open a directory for fsync (EPERM); NTFS commits the rename itself.
    if (process.platform !== 'win32') syncPath(dir, 'r');
  } catch (e) {
    for (const p of [partial, partial + '-wal', partial + '-shm']) rmSync(p, { force: true });
    throw e;
  }
  for (const old of snapshotDates(dir).slice(Math.max(1, keep)))
    rmSync(join(dir, `nerv-${old}.sqlite`), { force: true });
  return { file, bytes: statSync(join(dir, file)).size };
}

/** The local date a snapshot is due for, or undefined: once per local night, at or after `at`. */
export function snapshotDue(now: Date, timeZone: string, latest: string | undefined, at = SNAPSHOT_AT) {
  return briefDue(now, timeZone, at, latest);
}

/**
 * Checks every minute and takes the night's snapshot when due. One attempt per local date: a failure is logged once
 * (the reason only, never a path or database content) and retried the next night, so a broken disk cannot loop.
 * Then each configured off-host folder gets an encrypted copy of the newest snapshot: an unavailable folder (a disk not
 * plugged in) is retried every minute and logged once a night; any other failure is retried the next night.
 */
export function startSnapshots(
  home: string,
  database: () => string,
  timeZone: () => string,
  log: (line: string) => void = (l) => console.error(l),
  everyMs = 60_000,
  backup: () => BackupConfig | undefined = () => undefined,
  send?: SendCopy,
  now: () => Date = () => new Date(),
  notify: (message: string) => void = () => {},
  freeBytes: (path: string) => number = (path) => {
    const fs = statfsSync(path);
    return fs.bavail * fs.bsize;
  },
): () => Promise<void> {
  const dir = snapshotDir(home);
  const failures = failureTracker(join(home, 'backup-failures.json'), notify);
  let attempted: string | undefined,
    low = false,
    busy = false,
    stopped = false,
    running: Promise<void> = Promise.resolve();
  const copied = new Map<string, string>(),
    reported = new Map<string, string>(),
    retryAt = new Map<string, number>();
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      // B-162-T03: below LOW_DISK_BYTES free the snapshot waits (checked each minute) and the owner hears it once per
      // episode, and once more when the space is back, before SQLite itself runs out of room.
      const lowNow = freeBytes(home) < LOW_DISK_BYTES;
      if (lowNow !== low) {
        low = lowNow;
        const line = low
          ? "The disk holding NERV's data is nearly full (under 1 GB free): the nightly snapshot waits until space is freed."
          : "The disk holding NERV's data has room again: the nightly snapshot runs.";
        log(line);
        notify(line);
      }
      const zone = timeZone(),
        date = snapshotDue(now(), zone, snapshotDates(dir)[0]);
      if (date && attempted !== date && !low) {
        attempted = date;
        try {
          await takeSnapshot(database(), dir, date);
          failures.succeeded('snapshot', 'The nightly snapshot');
        } catch (e) {
          log(`Nightly snapshot for ${date} failed (${reason(e)}); next attempt tomorrow.`);
          failures.failed('snapshot', date, 'The nightly snapshot', reason(e));
        }
      }
      if (stopped) return;
      const config = backup();
      copyOffHost(dir, config, copied, reported, log, failures);
      if (send && !stopped) await sendToPeers(dir, config, send, copied, reported, retryAt, log, everyMs);
    } finally {
      busy = false;
    }
  };
  const run = () => {
    if (!busy && !stopped) running = tick();
  };
  const timer = setInterval(run, everyMs);
  timer.unref();
  run();
  // Stops the schedule; the promise settles once a tick already under way has finished.
  return () => {
    stopped = true;
    clearInterval(timer);
    return running;
  };
}

function copyOffHost(
  dir: string,
  config: BackupConfig | undefined,
  copied: Map<string, string>,
  reported: Map<string, string>,
  log: (line: string) => void,
  failures: ReturnType<typeof failureTracker>,
) {
  const newest = snapshotDates(dir)[0];
  if (!config?.publicKey || !newest) return;
  const publicKey = config.publicKey;
  config.copies.forEach((target, i) => {
    if (copied.get(target) === newest || copyDates(target)[0] === newest) return;
    try {
      writeCopy(join(dir, `nerv-${newest}.sqlite`), newest, target, publicKey, config.keep ?? COPY_KEEP);
      copied.set(target, newest);
      failures.succeeded(`copy-${i + 1}`, `Off-host copy ${i + 1}`);
    } catch (e) {
      const unavailable = !!e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT';
      if (!unavailable) copied.set(target, newest);
      if (reported.get(target) === newest) return;
      reported.set(target, newest);
      failures.failed(
        `copy-${i + 1}`,
        newest,
        `Off-host copy ${i + 1}`,
        unavailable ? 'its folder is not available' : reason(e),
      );
      log(
        unavailable
          ? `Off-host copy ${i + 1} for ${newest} waits: its folder is not available (disk not connected?).`
          : `Off-host copy ${i + 1} for ${newest} failed (${reason(e)}); next attempt tomorrow.`,
      );
    }
  });
}

/**
 * B-161-T02: failed nights in a row per class (the snapshot, each off-host copy), kept in the data home so a restart
 * between two failed nights still counts two. The second failed night tells the owner once, with the reason only; the
 * next success after that tells them it works again. One failure only logs.
 */
function failureTracker(file: string, notify: (message: string) => void) {
  type Failures = Record<string, { date: string; nights: number }>;
  const read = (): Failures => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Failures;
    } catch {
      return {}; // no failure yet
    }
  };
  const write = (all: Failures) => writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  return {
    failed(kind: string, date: string, label: string, why: string) {
      const all = read();
      if (all[kind]?.date === date) return; // the same night again (a restart): counted once
      const nights = (all[kind]?.nights ?? 0) + 1;
      write({ ...all, [kind]: { date, nights } });
      if (nights === 2) notify(`${label} failed two nights in a row (${why}); NERV tries again tomorrow.`);
    },
    succeeded(kind: string, label: string) {
      const all = read();
      const was = all[kind];
      if (!was) return;
      delete all[kind];
      write(all);
      if (was.nights >= 2) notify(`${label} works again.`);
    },
  };
}

/** Sends one encrypted copy to an enrolled peer over the Kaji line; rejects with code EREFUSED or EUNREACHABLE. */
export type SendCopy = (peer: string, date: string, copy: Buffer) => Promise<void>;

/** A peer that cannot be reached is tried again after this long; a refusal waits for the next night's snapshot. */
export const PEER_RETRY_MS = 10 * 60_000;

/**
 * F-062-T06: sends the newest snapshot, encrypted, to each peer in `backup.peers`. The copy is encrypted once per tick
 * for all peers. An unreachable peer is retried every PEER_RETRY_MS (and logged once a night); a refusal is logged
 * and waits for the next snapshot, so a peer that does not accept copies is not asked in a loop.
 */
async function sendToPeers(
  dir: string,
  config: BackupConfig | undefined,
  send: SendCopy,
  copied: Map<string, string>,
  reported: Map<string, string>,
  retryAt: Map<string, number>,
  log: (line: string) => void,
  everyMs: number,
) {
  const newest = snapshotDates(dir)[0];
  if (!config?.publicKey || !config.peers || !newest) return;
  const due = config.peers.filter((p) => copied.get('kaji:' + p) !== newest && (retryAt.get(p) ?? 0) <= Date.now());
  if (!due.length) return;
  const copy = encryptBackup(readFileSync(join(dir, `nerv-${newest}.sqlite`)), config.publicKey);
  for (const peer of due) {
    const key = 'kaji:' + peer;
    try {
      await send(peer, newest, copy);
      copied.set(key, newest);
      retryAt.delete(peer);
    } catch (e) {
      const unreachable = !!e && typeof e === 'object' && 'code' in e && e.code === 'EUNREACHABLE';
      if (unreachable) retryAt.set(peer, Date.now() + Math.max(PEER_RETRY_MS, everyMs));
      else copied.set(key, newest);
      if (reported.get(key) === newest) continue;
      reported.set(key, newest);
      log(
        unreachable
          ? `Copy for ${newest} to ${peer} waits: the base cannot be reached over the Kaji line; trying again later.`
          : `Copy for ${newest} to ${peer} was refused (${refusal(e)}); next attempt tomorrow.`,
      );
    }
  }
}

function refusal(e: unknown): string {
  return e && typeof e === 'object' && 'status' in e && typeof e.status === 'number' ? String(e.status) : reason(e);
}

function reason(e: unknown): string {
  if (e && typeof e === 'object' && 'code' in e && typeof e.code === 'string') return e.code;
  if (e instanceof Error && /^(Snapshot failed its integrity check|Database not found)\.$/.test(e.message))
    return e.message.slice(0, -1).toLowerCase();
  return 'unexpected error';
}
