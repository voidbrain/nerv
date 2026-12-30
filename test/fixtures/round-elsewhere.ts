// A second process of NERV on the same database. `begin ID`: it begins the runs of that schedule, says how many, and
// works on them until its standard input ends. `tick TIME…`: its scheduler looks at each of these times, and says what
// it did. Used by its two helpers below, which start this file.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Schedules } from '../../src/schedules.ts';

const FILE = fileURLToPath(import.meta.url);
const fileOf = (db: DatabaseSync) => (db.prepare('PRAGMA database_list').get() as { file: string }).file;
export const CONTEXT = {
  mainBase: true,
  billing: 'subscription',
  subscriptionShare: null,
  apiDaySpentUsd: 0,
  apiDayUsd: 0,
} as const;

/** Another process begins the runs of a schedule and works on them; `ends` stops it as a power cut would. */
export async function beginElsewhere(db: DatabaseSync, id: string): Promise<{ begun: number; ends(): Promise<void> }> {
  const child = spawn(process.execPath, [FILE, 'begin', fileOf(db), id], { stdio: ['pipe', 'pipe', 'inherit'] });
  const over = once(child, 'exit');
  const [said] = (await once(child.stdout, 'data')) as [Buffer];
  return {
    begun: Number(String(said)),
    async ends() {
      child.kill('SIGKILL');
      await over;
    },
  };
}

/** The scheduler of another process looks at each of these times; what it did with the runs that were due. */
export function tickElsewhere(db: DatabaseSync, ...times: string[]): string[] {
  const ran = spawnSync(process.execPath, [FILE, 'tick', fileOf(db), ...times], { encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(ran.stderr);
  return JSON.parse(ran.stdout) as string[];
}

/** Looks until no turn waits any more for what was asked of the system; what it did with the runs that were due. */
export async function tickUntilKnown(schedules: Schedules, time: Date): Promise<string[]> {
  for (let n = 0; ; n++) {
    const did = schedules.tick(time, CONTEXT).map((d) => d.outcome);
    if (!did.includes('waiting') || n === 200) return did;
    await pause(100);
  }
}

if (process.argv[1] === FILE) {
  const [, , what, file, ...rest] = process.argv;
  const schedules = new Schedules(new DatabaseSync(file!));
  if (what === 'begin') {
    process.stdout.write(String(schedules.begin(rest[0]!).due.length));
    process.stdin.resume(); // its round goes on
  } else {
    const did: string[] = [];
    for (const time of rest) did.push(...(await tickUntilKnown(schedules, new Date(time))));
    process.stdout.write(JSON.stringify(did));
  }
}
