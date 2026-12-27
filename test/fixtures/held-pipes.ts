// B-606: for the exit guard's message. A child's pipe stays open after the child has ended while a process that
// inherited it still runs. `getActiveResourcesInfo` calls such a pipe "PipeWrap", as it does the process's own standard
// streams, so the guard could not tell them apart.
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

const run = (command: string, args: string[]): string => {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return ''; // Only the names are lost.
  }
};

/** The file descriptors of this process's open pipes, without its own standard streams (-1 each on Windows). */
export function heldPipes(): number[] {
  const own: unknown[] = [process.stdout, process.stderr];
  const handles = (process as unknown as { _getActiveHandles(): { _handle?: { fd?: number } }[] })._getActiveHandles();
  return handles
    .filter((h) => !own.includes(h) && h._handle?.constructor.name === 'Pipe')
    .map((h) => h._handle?.fd ?? -1)
    .filter((fd) => fd < 0 || fd > 2);
}

/** On a Mac, what runs at the other end of these pipes: its program, pid and Chrome's `--type`; never a path. */
export function pipeHolders(fds: readonly number[]): string[] {
  if (process.platform !== 'darwin' || !fds.length) return [];
  // COMMAND PID USER FD unix 0x<this end> … ->0x<other end>
  const ends = run('lsof', ['-nP', '-U'])
    .split('\n')
    .map((line) => /^\S+\s+(\d+)\s+\S+\s+(\d+)\S*\s+unix\s+(0x\w+).*->(0x\w+)/.exec(line))
    .filter((m) => m !== null)
    .map(([, pid, fd, end, other]) => ({ pid: Number(pid), fd: Number(fd), end, other }));
  const others = new Set(ends.filter((e) => e.pid === process.pid && fds.includes(e.fd)).map((e) => e.other));
  const pids = new Set(ends.filter((e) => e.pid !== process.pid && others.has(e.end)).map((e) => e.pid));
  return [...pids].map((pid) => {
    const program = basename(run('ps', ['-o', 'comm=', '-p', String(pid)]).trim()) || 'a process';
    const type = / --type=([\w.-]+)/.exec(run('ps', ['-ww', '-o', 'args=', '-p', String(pid)]))?.[1];
    return `${program} (pid ${pid}${type ? `, ${type}` : ''})`;
  });
}
