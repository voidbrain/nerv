/**
 * F-256-T12: a service on this Mac that runs older code than main: merged is not running. launchd says which folder a
 * service runs in and its process when it started; the folder's own Git history says which commit it held then.
 * Reads only. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { inClone, mainOf } from './keeper-clones.ts';
import type { Reading } from './keeper.ts';

/** The service of each project that runs one here. */
export const SERVICES = { coordinator: 'io.voidbrain.coordinator-index', nerv: 'io.nerv.agent' } as const;

export interface RunningService {
  folder: string;
  started: Date;
}

const ask = async (program: string, args: string[]) =>
  (
    await promisify(execFile)(program, args, {
      encoding: 'utf8',
      env: { ...gitCommandEnv(), LC_ALL: 'C' },
      timeout: 10_000,
    })
  ).stdout;

export async function runningService(project: string): Promise<RunningService> {
  const said = await ask('launchctl', [
    'print',
    `gui/${process.getuid?.()}/${SERVICES[project as keyof typeof SERVICES]}`,
  ]);
  const folder = /^\tworking directory = (.+)$/m.exec(said)?.[1];
  const pid = /^\tpid = (\d+)$/m.exec(said)?.[1];
  if (!folder || !pid) throw new Error('its service does not run');
  const started = new Date((await ask('ps', ['-o', 'lstart=', '-p', pid])).trim());
  if (Number.isNaN(started.getTime())) throw new Error('its service does not say when it started');
  return { folder, started };
}

/** The commit a folder held at a time; null when its history does not reach back that far. */
export async function heldAt(folder: string, at: Date): Promise<string | null> {
  const history = await ask('git', ['-C', folder, 'reflog', 'show', 'HEAD', '--format=%H %gd', '--date=unix']);
  for (const line of history.split('\n')) {
    const m = /^([0-9a-f]{40}) HEAD@\{(\d+)\}$/.exec(line);
    if (m && Number(m[2]) * 1000 <= at.getTime()) return m[1]!;
  }
  return null;
}

export async function serviceReading(
  clones: string,
  project: string,
  service: (project: string) => Promise<RunningService> = runningService,
): Promise<Reading> {
  try {
    const { folder, started } = await service(project);
    const running = await heldAt(folder, started);
    const main = await mainOf(clones, project);
    if (!running || !main) return { unread: 'The commit that the service runs, or that of main, is not known.' };
    const newer = (...args: string[]) => inClone(clones, project, ...args, '--', 'src', 'tools');
    // Fails too when the clone does not know the commit: what runs is then not on main.
    const onMain = await inClone(clones, project, 'merge-base', '--is-ancestor', running, main).then(
      () => true,
      () => false,
    );
    if (!onMain) return { unread: `The service runs ${running.slice(0, 9)}, which is not on main.` };
    if (!(await newer('diff', '--name-only', running, main)).trim()) return { found: [] };
    const came = await newer('log', '--first-parent', '--reverse', '--format=%cI', `${running}..${main}`);
    const since = Date.parse(came.split('\n')[0]!);
    return {
      found: [
        {
          subject: 'service',
          what: `The service runs ${running.slice(0, 9)}; main has newer code (${main.slice(0, 9)}).`,
          clears: 'The service is updated and started again.',
          ...(Number.isNaN(since) ? {} : { since: new Date(since).toISOString() }),
        },
      ],
    };
  } catch (e) {
    return { unread: `Not read: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}` };
  }
}
