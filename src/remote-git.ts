import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** How src/remote-git-runner.ts ends when git ran past its limit, and when git could not start. */
const TIMEOUT_EXIT = 124;
const SPAWN_ERROR_EXIT = 127;

const REMOTE_GIT_COMMANDS = new Set(['fetch', 'push', 'ls-remote', 'clone', 'pull']);
const GIT_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
  '--exec-path',
]);

/** The program that holds git: a file of its own, not `node -e`, so its command line stays short. */
const RUNNER = fileURLToPath(new URL('./remote-git-runner.ts', import.meta.url));

/** The same program as text, for a computer that has no NERV yet: `node --input-type=module - <remoteGitCall(…)>`. */
export const REMOTE_GIT_PROGRAM = readFileSync(RUNNER, 'utf8');

/** What the runner is asked, as its last argument. */
interface RemoteGitCall {
  limitMs: number;
  graceMs?: number;
  /** Stop when the caller's end of its input closes. */
  watchStdin: boolean;
  win: boolean;
  taskkill: string;
}
export const REMOTE_GIT_EXITS = { timeoutExit: TIMEOUT_EXIT, spawnErrorExit: SPAWN_ERROR_EXIT };
const remoteGitCall = (args: readonly string[], call: RemoteGitCall) =>
  JSON.stringify({ ...call, ...REMOTE_GIT_EXITS, args });

export interface RemoteGitOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBuffer?: number;
  /** Override for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Override for tests; defaults to `'taskkill'`. */
  taskkill?: string;
}

export interface RemoteGitAsyncOptions extends RemoteGitOptions {
  /** Stop appending to `out` and `err` once each reaches this length. */
  captureLimit?: number;
  /** Stop the command when total kept output bytes pass this bound. */
  outputBound?: number;
  /** Optional per-line reducer applied to stdout before counting against `outputBound`. */
  line?: (line: string) => string;
  /** At its end git is asked first, and has this long to take its lock files away; without it, it is ended at once. */
  graceMs?: number;
  /** Stops the command and all it started, as its time limit does. */
  signal?: AbortSignal;
}

export interface RemoteGitAsyncResult {
  status: number | null;
  out: string;
  err: string;
  timedOut: boolean;
  outputExceeded: boolean;
  spawnError?: string;
}

export interface RemoteGitError extends Error {
  status: number | null;
  code?: string;
  timedOut: boolean;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

/** True when the git subcommand in `args` can contact a remote (fetch, push, ls-remote, clone, pull). */
export function isRemoteGitArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return false;
    if (GIT_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return REMOTE_GIT_COMMANDS.has(arg);
  }
  return false;
}

/** Runs a remote git command synchronously through the shared process-tree runner. */
export function runRemoteGitSync(
  args: readonly string[],
  options: RemoteGitOptions & { encoding: BufferEncoding },
): string;
export function runRemoteGitSync(args: readonly string[], options: RemoteGitOptions): Buffer;
export function runRemoteGitSync(
  args: readonly string[],
  options: RemoteGitOptions & { encoding?: BufferEncoding },
): string | Buffer {
  const win = (options.platform ?? process.platform) === 'win32';
  const taskkill = options.taskkill ?? 'taskkill';
  const payload = remoteGitCall(args, { limitMs: options.timeoutMs, watchStdin: false, win, taskkill });
  const base = {
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs + 10_000,
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
  };
  try {
    return options.encoding
      ? execFileSync(process.execPath, [RUNNER, payload], { ...base, encoding: options.encoding })
      : execFileSync(process.execPath, [RUNNER, payload], base);
  } catch (e) {
    const err = e as { status?: number | null; code?: string; stderr?: string | Buffer; stdout?: string | Buffer };
    const stderr = Buffer.isBuffer(err.stderr) ? err.stderr.toString('utf8') : (err.stderr ?? '');
    const timedOut = err.status === TIMEOUT_EXIT || err.code === 'ETIMEDOUT';
    const message = timedOut
      ? `git ${args.join(' ')} timed out after ${options.timeoutMs} ms`
      : `Command failed: git ${args.join(' ')}${stderr ? `\n${stderr}` : ''}`;
    const wrapped: RemoteGitError = Object.assign(new Error(message), {
      status: err.status ?? null,
      ...(timedOut ? { code: 'ETIMEDOUT' } : err.code ? { code: err.code } : {}),
      timedOut,
      stdout: err.stdout,
      stderr: err.stderr,
    });
    throw wrapped;
  }
}

/** Runs a remote git command asynchronously through the shared process-tree runner. */
export function runRemoteGitAsync(
  args: readonly string[],
  options: RemoteGitAsyncOptions,
): Promise<RemoteGitAsyncResult> {
  const win = (options.platform ?? process.platform) === 'win32';
  const taskkill = options.taskkill ?? 'taskkill';
  const { timeoutMs: limitMs, graceMs } = options;
  const payload = remoteGitCall(args, { limitMs, graceMs, watchStdin: true, win, taskkill });
  return new Promise((resolve) => {
    const runner = spawn(process.execPath, [RUNNER, payload], {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    });
    let out = '';
    let err = '';
    let partial = '';
    let bytes = 0;
    let settled = false;
    const finish = (result: RemoteGitAsyncResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(outer);
      options.signal?.removeEventListener('abort', stop);
      resolve(result);
    };
    const outer = setTimeout(() => {
      runner.stdin?.end();
      if (runner.pid !== undefined) runner.kill('SIGKILL');
      finish({ status: null, out, err, timedOut: true, outputExceeded: false });
    }, options.timeoutMs + 10_000);
    // The runner stops git and what git started when its input closes.
    const stop = () => {
      runner.stdin?.end();
      finish({ status: null, out, err, timedOut: true, outputExceeded: false });
    };
    // B-586-T03: attach error listeners first; with no fd left the child has no streams.
    runner.on('error', (e) => {
      finish({ status: null, out, err, timedOut: false, outputExceeded: false, spawnError: e.message });
    });
    runner.stdin?.on('error', () => undefined);
    if (options.signal?.aborted) stop();
    else options.signal?.addEventListener('abort', stop, { once: true });
    const withinBound = (more: number): boolean => {
      if (options.outputBound === undefined) return true;
      bytes += more;
      if (bytes + Buffer.byteLength(partial) <= options.outputBound) return true;
      runner.stdin?.end();
      if (runner.pid !== undefined) runner.kill('SIGTERM');
      finish({ status: null, out, err, timedOut: false, outputExceeded: true });
      return false;
    };
    const { line, captureLimit } = options;
    if (line) runner.stdout?.setEncoding('utf8');
    runner.stdout?.on('data', (chunk: Buffer | string) => {
      if (line) {
        const lines = (partial + String(chunk)).split('\n');
        partial = lines.pop() ?? '';
        const kept = lines.map((l) => line(l) + '\n').join('');
        if (withinBound(Buffer.byteLength(kept))) out += kept;
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!withinBound(buf.length)) return;
      if (captureLimit === undefined || out.length < captureLimit) out += buf.toString('utf8');
    });
    runner.stderr?.on('data', (chunk: Buffer) => {
      if (!withinBound(chunk.length)) return;
      if (captureLimit === undefined || err.length < captureLimit) err += chunk.toString('utf8');
    });
    runner.once('close', (code) => {
      if (line && partial) out += line(partial);
      if (code === TIMEOUT_EXIT) {
        finish({ status: null, out, err, timedOut: true, outputExceeded: false });
        return;
      }
      if (code === SPAWN_ERROR_EXIT) {
        finish({
          status: null,
          out,
          err,
          timedOut: false,
          outputExceeded: false,
          spawnError: err.trim() || 'git could not start',
        });
        return;
      }
      finish({ status: code, out, err, timedOut: false, outputExceeded: false });
    });
  });
}

/** What a remote git command answers, off the event loop; rejects when it fails, is stopped or passes a limit. */
export async function remoteGitText(args: readonly string[], options: RemoteGitAsyncOptions): Promise<string> {
  const r = await runRemoteGitAsync(args, options);
  if (r.status === 0 && !r.timedOut && !r.outputExceeded) return r.out;
  const why = r.timedOut ? 'was stopped' : r.outputExceeded ? 'answered too much' : (r.spawnError ?? r.err.trim());
  throw new Error(`git ${args.join(' ')}: ${why}`);
}
