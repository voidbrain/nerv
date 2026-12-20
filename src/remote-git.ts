import { execFile, execFileSync } from 'node:child_process';

/**
 * B-447-T07, B-474-T01: every git call that reaches a remote runs in a process tree stopped whole at its limit. A
 * timeout that kills only git leaves its transport (ssh, upload-pack, receive-pack) running: on POSIX git stops its
 * own child, not that child's children; on Windows not even the child.
 *
 * The runner runs git (a process group of its own on POSIX, `taskkill /T` on Windows) and exits 124 at the limit.
 * Git's output passes through it, so only the runner holds the caller's pipes: at the limit it exits at once and the
 * caller returns, while a detached taskkill finishes stopping the tree on Windows (waiting for it held a check up to
 * 2245 ms past a 500 ms limit on Windows CI). A taskkill that cannot start is swallowed: the limit still applies.
 */
const TREE_RUNNER = `
const { spawn } = require('node:child_process');
const [limit, platform, killer, ...args] = JSON.parse(process.argv[1]);
const win = platform === 'win32';
const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: !win });
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  if (win) spawn(killer, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
  process.exit(124);
}, limit);
child.on('error', () => process.exit(127));
child.on('close', (code) => {
  clearTimeout(timer);
  if (!timedOut) process.exitCode = code ?? 1;
});
`;

export interface RemoteGitOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** The caller's own pipes: git's error output is kept unless this says 'ignore'. */
  stderr?: 'pipe' | 'ignore';
  maxBuffer?: number;
  /** Test seams: the platform's way of stopping the tree, and the program that does it on Windows. */
  platform?: NodeJS.Platform;
  killer?: string;
}

function runner(args: readonly string[], o: RemoteGitOptions): string[] {
  return [
    '-e',
    TREE_RUNNER,
    JSON.stringify([o.timeoutMs, o.platform ?? process.platform, o.killer ?? 'taskkill', ...args]),
  ];
}

/** Runs git against a remote and returns its output; past the limit the whole tree is stopped and this throws. */
export function remoteGit(args: readonly string[], o: RemoteGitOptions): string {
  return execFileSync(process.execPath, runner(args, o), {
    cwd: o.cwd,
    env: o.env,
    stdio: ['ignore', 'pipe', o.stderr ?? 'pipe'],
    encoding: 'utf8',
    maxBuffer: o.maxBuffer,
    timeout: o.timeoutMs + 10_000,
  });
}

/** The same without holding the event loop (B-436-T02). */
export function remoteGitAsync(args: readonly string[], o: RemoteGitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      runner(args, o),
      { cwd: o.cwd, env: o.env, encoding: 'utf8', maxBuffer: o.maxBuffer, timeout: o.timeoutMs + 10_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}
