import { execFile, execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { promisify } from 'node:util';

// B-447-T07, B-474-T01: runs git with the given arguments and stops its whole process tree when the limit passes (a
// process group on POSIX, `taskkill /T` on Windows), exiting 124. Git's output passes through this runner, so only the
// runner holds the caller's pipes: the caller waits for the runner alone, not for git's children (waiting on their
// inherited pipe held the check to 2245 ms past a 500 ms limit on Windows CI). On Windows the runner waits for taskkill,
// since a detached one ran after the runner left and git's children were already out of its reach. A taskkill that
// cannot start or fails falls back to stopping git itself: the limit still ends the call. A runner that is itself
// stopped takes git's tree with it.
export const TREE_RUNNER = `
const { spawn, spawnSync } = require('node:child_process');
const [limit, ...args] = JSON.parse(process.argv[1]);
const win = process.platform === 'win32';
const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: !win });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
let timedOut = false;
const stopTree = () => {
  if (win) {
    const r = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    if (r.error || r.status !== 0) {
      try { child.kill('SIGKILL'); } catch {}
    }
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
};
const timer = setTimeout(() => {
  timedOut = true;
  stopTree();
  process.exit(124);
}, limit);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { stopTree(); process.exit(143); });
child.on('error', () => process.exit(127));
child.on('close', (code) => {
  clearTimeout(timer);
  if (!timedOut) process.exitCode = code ?? 1;
});
`;

/** The runner's own exit status for a call that reached its limit. */
export const TREE_TIMEOUT_STATUS = 124;

const execFileAsync = promisify(execFile);
const runnerArgs = (args: string[], timeoutMs: number) => ['-e', TREE_RUNNER, JSON.stringify([timeoutMs, ...args])];
/** The caller's own wait outlasts the runner's by this much: the runner is what stops git. */
const GRACE_MS = 10_000;

/** True for an error from a call the runner stopped at its limit. */
export const treeTimedOut = (e: unknown): boolean => (e as { status?: unknown }).status === TREE_TIMEOUT_STATUS;

/** Runs `git <args>` (its stdout back as text); a call past `timeoutMs` has its whole process tree stopped and throws. */
export function remoteGitSync(
  args: string[],
  timeoutMs: number,
  options: Omit<ExecFileSyncOptionsWithStringEncoding, 'encoding' | 'timeout'> = {},
): string {
  return execFileSync(process.execPath, runnerArgs(args, timeoutMs), {
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
    encoding: 'utf8',
    timeout: timeoutMs + GRACE_MS,
  });
}

/** The same without holding the event loop. */
export async function remoteGitAsync(
  args: string[],
  timeoutMs: number,
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, runnerArgs(args, timeoutMs), {
    ...options,
    timeout: timeoutMs + GRACE_MS,
  });
  return stdout;
}
