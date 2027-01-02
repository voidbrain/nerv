/**
 * F-258-T10: whether a process that wrote its number down has ended. NERV is more than one process on one database, and
 * during an update two NERVs: what another one began is over only when that process is gone. A number alone is not
 * enough, another program can have it since: the time it started goes with it (src/process-tree.ts). Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { listProcesses, SLOW_PS_MS, type KnownProcess } from './process-tree.ts';
import { processAlive } from './stall-watch.ts';

/** This process, as it writes itself down. */
export const SELF: KnownProcess = [process.pid, Math.round(performance.timeOrigin)];
/** The system says whole seconds, and a busy one needs a while until the program itself counts. */
const CLOSE_MS = 30_000;
/** One that worked is asked again after this long: until then a number does not come round to another program. */
const AGAIN_MS = 10 * 60_000;
/** A cold PowerShell on a busy Windows needs this long (as src/node-lifecycle-execution.ts). */
const POWERSHELL_MS = 60_000;

/** When the process with this number started, in epoch ms; undefined when it cannot be read. */
export async function bornAt(pid: number, platform: NodeJS.Platform = process.platform): Promise<number | undefined> {
  if (platform !== 'win32') return (await listProcesses('/bin/ps', SLOW_PS_MS))?.find((p) => p.pid === pid)?.started;
  const ask = `[Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().ToString('o')`;
  try {
    const args = ['-NoProfile', '-NonInteractive', '-Command', ask];
    const { stdout } = await promisify(execFile)('powershell', args, { timeout: POWERSHELL_MS, windowsHide: true });
    const born = Date.parse(stdout.trim());
    return Number.isNaN(born) ? undefined : born;
  } catch {
    return undefined;
  }
}

const said = new Map<string, { at: number; gone: boolean }>();
/** The questions out now, each by the process it is about. */
const asking = new Map<string, Promise<void>>();

/** Settles once every question out now is answered: what `processGone` says next is no longer a wait for it. */
export const answered = async (): Promise<void> => void (await Promise.all(asking.values()));

/**
 * Whether that process has ended; null while nobody can tell. It never waits: a number in use is asked of the system
 * beside, and the next look has the answer. A program is started only for a number that another process has now.
 */
export function processGone(known: KnownProcess, read: typeof bornAt = bornAt): boolean | null {
  const [pid, started] = known;
  if (pid === process.pid) return started !== SELF[1];
  if (!processAlive(pid)) return true;
  const key = known.join(' ');
  const last = said.get(key);
  const fresh = last && Date.now() - last.at <= AGAIN_MS;
  if (!asking.has(key) && !fresh) {
    const question = read(pid)
      .catch(() => undefined)
      .then((born) => {
        if (born === undefined || Number.isNaN(born)) said.delete(key);
        else said.set(key, { at: Date.now(), gone: Math.abs(born - started) > CLOSE_MS });
        asking.delete(key);
      });
    asking.set(key, question);
  }
  // An answer of long ago is none: the number may have come round since.
  return fresh ? last.gone : null;
}
