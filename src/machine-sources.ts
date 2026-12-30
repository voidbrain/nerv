/** F-256-T19: where the keeper of the machine reads this Mac or server: the system's load, `ps`, the disk and the backups. */
import { execFile } from 'node:child_process';
import { availableParallelism, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { dataHome, readConfig } from './config.ts';
import { freeGB } from './disk-guard.ts';
import type { HeardUsage } from './kaji-link.ts';
import { MachineKeeper, type MachineSources } from './machine-keeper.ts';
import { copyDates } from './offhost.ts';
import { NODE_FLAGS } from './process-client.ts';
import { DISK_MIN_FREE_GB } from './queue-disk.ts';
import { dataFolders, DRILL_DAYS, readDrills } from './restore-drill.ts';
import { rounds } from './watch-rounds.ts';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('cli.ts', import.meta.url));

/** The three programs that use the processor most, all their processes together; names only, never what they were given. */
export function busiest(ps: string): string[] {
  const sum = new Map<string, number>();
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+(?:[.,]\d+)?)\s+(\S.*)$/.exec(line);
    if (!m) continue;
    const name = m[2]!.trim().split('/').at(-1)!.slice(0, 40);
    sum.set(name, (sum.get(name) ?? 0) + Number(m[1]!.replace(',', '.')));
  }
  return [...sum]
    .filter(([, n]) => n >= 5)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, n]) => `${name} ${Math.round(n)} %`);
}

/** Starts the keeper's rounds; `runs`: whether this base is the one that looks. */
export function startMachineKeeper(
  db: DatabaseSync,
  sources: MachineSources,
  timeZone: () => string,
  runs: () => Promise<boolean>,
  everyMs: number,
): { keeper: MachineKeeper; timer: NodeJS.Timeout } {
  const keeper = new MachineKeeper(db, sources, timeZone);
  return { keeper, timer: rounds('Keeper of the machine', async () => (await runs()) && keeper.tick(), everyMs) };
}

/** `bases`: every base; `usage`: what the other ones last said of themselves. */
export function machineSources(
  home: string,
  here: string,
  bases: () => Promise<readonly { baseId: string; self: boolean; status: string }[]>,
  usage: () => Record<string, HeardUsage>,
  free: () => number = () => freeGB(home),
): MachineSources {
  return {
    here,
    minFreeGB: DISK_MIN_FREE_GB,
    sample: async () => ({ load: loadavg()[1]!, cores: availableParallelism(), free: Math.round(free() * 1024 ** 3) }),
    programs: async () =>
      busiest((await run('ps', ['-Aceo', 'pcpu=,comm='], { encoding: 'utf8', timeout: 10_000 })).stdout),
    others: async () =>
      (await bases())
        .filter((b) => !b.self && b.status === 'enrolled')
        .map((b) => ({ id: b.baseId, heard: usage()[b.baseId] })),
    folders: () => dataFolders(home),
    copies: () => {
      const { copies: folders = [], peers = [] } = readConfig(home).backup ?? {};
      if (!folders.length) return peers.length ? { newest: null, peers: true } : null;
      const newest = folders.flatMap((f) => copyDates(f).slice(0, 1)).sort();
      return { newest: newest.at(-1) ?? null };
    },
    drills: () => readDrills(home),
    // The command says each result, and exits with 1 when one failed: the kept drill says so too.
    drill: async () => {
      if (home !== dataHome()) throw new Error('A restore is tried for the data home of this service only.');
      await run(process.execPath, [...NODE_FLAGS, CLI, 'backup', 'drill'], { timeout: 10 * 60_000 }).catch(
        (e: { code?: unknown }) => {
          if (e.code !== 1) throw new Error('The restore could not be tried.');
        },
      );
    },
    drillDays: () => readConfig(home).backup?.drillDays ?? DRILL_DAYS,
  };
}
