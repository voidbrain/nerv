import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Probes } from './apps-state.ts';

/**
 * F-265-T04: one lock per app, for start, stop, idle stop and update (docs/decisions/app-contract.md, "One at a time").
 * It names the process that holds it and when that process started: after a restart of the Mac another program can have
 * the same number.
 */
export type AppOperation = 'start' | 'stop' | 'update';
interface AppLock {
  release: () => void;
}

/** When the process started, as ps says it, always in UTC so a new time zone changes nothing; null: no such process. */
export async function processStart(probes: Probes, pid: number): Promise<string | null> {
  const { status, out } = await probes.run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { TZ: 'UTC' });
  return status === 0 && out.trim() ? out.trim() : null;
}
const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
/** The lock's text; null: there is none. One that cannot be read is an error: nobody may take it for released. */
function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if (gone(e)) return null;
    throw new Error(`NERV cannot read the lock ${path}, so it starts and stops nothing.`);
  }
}
const TRIES = 20;
function holderOf(text: string): { operation: AppOperation; pid: number; started: string } | null {
  try {
    const v = JSON.parse(text) as { operation: AppOperation; pid: number; started: string };
    const sound = ['start', 'stop', 'update'].includes(v.operation) && Number.isInteger(v.pid) && v.pid > 0;
    return sound && typeof v.started === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** Which operation holds the lock of `id` now, with its process alive; null: none. */
export async function lockHolder(home: string, id: string, probes: Probes): Promise<AppOperation | null> {
  const holder = holderOf(read(join(home, 'app-locks', `${id}.json`)) ?? '');
  return holder && (await processStart(probes, holder.pid)) === holder.started ? holder.operation : null;
}

/** Takes the lock of `id`, or says which operation holds it. A lock whose process is gone is moved aside first. */
export async function takeLock(
  home: string,
  id: string,
  operation: AppOperation,
  probes: Probes,
): Promise<AppLock | AppOperation> {
  const folder = join(home, 'app-locks');
  const lock = join(folder, `${id}.json`);
  const started = await processStart(probes, process.pid);
  if (!started) throw new Error('This Mac does not say when NERV started, so NERV cannot lock the app.');
  const token = randomBytes(8).toString('hex');
  const own = JSON.stringify({ operation, pid: process.pid, started, token });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temporary = `${lock}.${token}`;
  writeFileSync(temporary, own, { mode: 0o600 });
  try {
    for (let i = 0; i < TRIES; i++) {
      try {
        linkSync(temporary, lock); // whole or not at all, and never over another one
        return {
          release: () => {
            if (read(lock) === own) rmSync(lock, { force: true });
          },
        };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const seen = read(lock);
      if (seen === null) continue; // released meanwhile
      const holder = holderOf(seen);
      if (holder && (await processStart(probes, holder.pid)) === holder.started) return holder.operation;
      // Left over. Between the look and here another process may have cleared it and taken a lock of its own.
      if (read(lock) !== seen) continue;
      const aside = `${temporary}.old`;
      try {
        renameSync(lock, aside);
      } catch (e) {
        if (gone(e)) continue;
        throw e;
      }
      if (read(aside) !== seen)
        try {
          linkSync(aside, lock);
        } catch {
          // a third process holds the lock now
        }
      rmSync(aside, { force: true });
    }
    throw new Error(`NERV could not lock ${id}: try again.`);
  } finally {
    rmSync(temporary, { force: true });
  }
}
