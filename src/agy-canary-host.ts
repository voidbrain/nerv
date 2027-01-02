// B-493: what NERV itself does around the canary of agy's sandbox check (src/agy-self-check.ts): the places it may try to
// reach, the question to macOS while it runs, and the removal of what a crashed check left.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { canaryMark } from './agy-canary.ts';

/**
 * Asks macOS about the canary once it has written its number in `dir`, and lets it go on. Undefined: it never did before
 * `ended`.
 */
export async function askCanary(
  dir: string,
  ended: AbortSignal,
  ask: (pid: number) => Promise<string[]>,
): Promise<{ pid: number; reached: string[] | Error } | undefined> {
  const file = join(dir, 'pid');
  for (; !ended.aborted; await wait(20)) {
    const pid = Number(existsSync(file) && /^(\d+)\n$/.exec(readFileSync(file, 'utf8'))?.[1]);
    if (!pid) continue;
    const reached = await ask(pid).catch((e: Error) => e);
    writeFileSync(join(dir, 'asked'), '');
    return { pid, reached };
  }
  return undefined;
}

/**
 * The temp folders a job may write. macOS is asked for the user's: without TMPDIR Node takes /tmp for it. No answer is an
 * error, so the job is refused.
 */
export function tempFolders(): string[] {
  const folders = ['/tmp', tmpdir()];
  if (process.platform === 'darwin')
    folders.push(
      execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 5000 }).trim(),
    );
  return [...new Set(folders.map((folder) => realpathSync.native(folder)))];
}

/** Listeners of NERV's own for the canary to try: one on the loopback address, Unix sockets in the temp folders. */
export async function listeners(socketPaths: string[]) {
  const reached: string[] = [];
  const servers: Server[] = [];
  try {
    for (const [name, at] of [
      ['127.0.0.1', { host: '127.0.0.1', port: 0 }],
      ...socketPaths.map((path) => [path, { path }] as const),
    ] as const) {
      const server = createServer((socket) => {
        reached.push(name);
        socket.destroy();
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(at, resolve));
    }
  } catch (e) {
    for (const server of servers) server.close();
    throw e;
  }
  return {
    reached,
    port: (servers[0]!.address() as AddressInfo).port,
    close: () => servers.forEach((server) => server.close()),
  };
}

const LEFT_OVER = /^nerv-canary-([0-9a-f]{16})(-read|\.sock)?$/;
/** Longer than a check can take: what is older is of one that crashed. */
const CRASHED_AFTER_MS = 3_600_000;

/**
 * Removes what a check that crashed left behind: only entries with a check's name and exactly what NERV puts in them. In
 * the worktree, which one job uses at a time, at any age; elsewhere another job's check may be running.
 */
export function sweep(folders: string[], worktree: string): void {
  const crashed = (path: string, id: string, kind?: string) => {
    const found = lstatSync(path);
    if (Date.now() - found.mtimeMs < CRASHED_AFTER_MS) return false;
    if (kind === '.sock') return found.isSocket();
    if (!found.isFile()) return false;
    return kind ? found.size === id.length && readFileSync(path, 'utf8') === id : found.size === 0;
  };
  for (const folder of folders.filter((f) => statSync(f, { throwIfNoEntry: false })?.isDirectory()))
    for (const name of readdirSync(folder)) {
      const [, id, kind] = LEFT_OVER.exec(name) ?? [];
      const path = join(folder, name);
      try {
        if (id && crashed(path, id, kind)) rmSync(path);
      } catch (e) {
        // Gone since the list was read: another job's check removed its own file.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    }
  for (const name of readdirSync(worktree)) {
    const id = LEFT_OVER.exec(name)?.[1];
    const dir = join(worktree, name);
    if (!id || !lstatSync(dir).isDirectory()) continue;
    const own = readdirSync(dir).every((entry) => {
      const path = join(dir, entry);
      if (!lstatSync(path).isFile()) return false;
      const text = readFileSync(path, 'utf8');
      if (entry === '.gitignore') return text === '*\n';
      if (entry === 'pid') return /^(\d+\n)?$/.test(text);
      if (entry === 'asked') return text === '';
      return entry === 'canary.mjs' && text.startsWith(canaryMark(id));
    });
    if (own) rmSync(dir, { recursive: true });
  }
}
