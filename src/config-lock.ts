/**
 * The lock around a save of config.json: one NERV process at a time, a lock left by one that is gone is taken over, and
 * Windows' refusals of a file that is open for a moment are waited for. Plain TypeScript.
 */
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** How long a save waits for another process's save; a save takes milliseconds, and the wait blocks its thread. */
const CONFIG_LOCK_WAIT_MS = 3_000;
/** A lock older than this was left by a process that stopped mid-save, even if its process id is in use again. */
const CONFIG_LOCK_STALE_MS = 30_000;
/** B-557: what Windows answers to an open of the lock while its holder is deleting it. */
const LOCK_DELETING = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
/**
 * B-557-T02: Windows refuses to delete a file another process has open for a moment: try again a few times. Never an
 * error, as the save it follows is already written or has its own error; a lock that stays is taken over once stale.
 */
function removeLock(path: string): void {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return rmSync(path, { force: true });
    } catch {
      pause(20);
    }
  }
}
/**
 * B-422-T01 review: a lock whose process is gone, or older than any save, is moved aside under a name of its own
 * before it is removed, so two waiters never both break it. The caller tries to take the lock again either way.
 */
function breakStaleLock(lock: string): void {
  let seen: ReturnType<typeof statSync>, pid: number;
  try {
    seen = statSync(lock);
    pid = Number(readFileSync(lock, 'utf8'));
  } catch {
    return; // released meanwhile
  }
  const dead = Number.isInteger(pid) && pid > 0 && !processAlive(pid);
  if (!dead && Date.now() - seen.mtimeMs <= CONFIG_LOCK_STALE_MS) return;
  const aside = `${lock}.stale-${randomBytes(6).toString('hex')}`;
  try {
    renameSync(lock, aside);
  } catch {
    return; // another waiter moved it first, or Windows refused the move
  }
  // Between the check and the move another waiter may have broken it and taken a lock of its own: put that one back.
  if (statSync(aside).ino !== seen.ino)
    try {
      linkSync(aside, lock);
    } catch {
      // a third process holds the lock now
    }
  removeLock(aside);
}
/** Windows refuses a rename over a file another process has open for a moment: try again a few times. */
export function renameOver(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY')) throw e;
      pause(20);
    }
  }
}
/**
 * B-422-T01: runs `fn` holding config.json.lock (its holder's process id inside), so no two NERV processes (the
 * service, its child processes, a CLI command, a root migration) change config.json at once. A lock left by a process
 * that is gone is taken over; a live holder is waited for at most {@link CONFIG_LOCK_WAIT_MS}. On Windows a lock being
 * deleted is waited for the same way (B-557), then its own error is thrown.
 */
export function withConfigLock<T>(home: string, fn: () => T): T {
  return withFileLock(join(home, 'config.json.lock'), fn);
}

/** F-280-T01: the same lock for another file NERV's processes share: `lock` is its name with `.lock`. */
export function withFileLock<T>(lock: string, fn: () => T): T {
  for (const until = Date.now() + CONFIG_LOCK_WAIT_MS; ;) {
    let fd: number;
    try {
      fd = openSync(lock, 'wx', 0o600);
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      const deleting = process.platform === 'win32' && LOCK_DELETING.has(code ?? '');
      if (code !== 'EEXIST' && !deleting) throw e;
      if (!deleting) breakStaleLock(lock);
      if (Date.now() > until)
        throw deleting ? e : new Error(`${basename(lock, '.lock')} is being saved by another NERV process: try again.`);
      pause(10);
      continue;
    }
    try {
      writeSync(fd, String(process.pid));
    } finally {
      closeSync(fd);
    }
    break;
  }
  try {
    return fn();
  } finally {
    removeLock(lock);
  }
}
