import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve as resolvePath } from 'node:path';
import type { askReach } from './agy-reach.ts';

/**
 * B-493-T15: agy's program file, and the one way to start it that can open no browser: for its limits (B-439-T09) and for
 * the check before a job, whether it is signed in.
 */

/** agy's own file: the first of that name on the path that can run, by its real path. A relative folder is none. */
export function findAgy(path: string, bin = 'agy'): string | undefined {
  for (const file of isAbsolute(bin) ? [bin] : path.split(delimiter).map((dir) => join(dir, bin))) {
    try {
      if (!isAbsolute(file) || !statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return realpathSync(file);
    } catch {
      // Not there.
    }
  }
  return undefined;
}

/** How a program of macOS (one or more processors) or Linux begins. */
const PROGRAMS = ['cffaedfe', 'cafebabe', 'cafebabf', '7f454c46'];

/**
 * Whether the file is a script, whose program NERV could not compare: only the script would be. One of a program in
 * `mayRun` is none (the tests' fake agy).
 */
export function isScript(file: string, mayRun: readonly string[] = []): boolean {
  const start = Buffer.alloc(1024);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, start, 0, start.length, 0);
  } finally {
    closeSync(fd);
  }
  if (PROGRAMS.includes(start.toString('hex', 0, 4))) return false;
  return !mayRun.some((program) => start.toString('utf8').startsWith(`#!${program}\n`));
}

/** agy asks to sign in, in words or with a link. */
export const SIGN_IN =
  /authentication required|authorization code|not (signed|logged) in|please (sign|log) in|https?:\/\/[^\s"]{0,300}(auth|login|signin)/i;
/** Longer than anything SIGN_IN matches: what a new piece of output is searched together with. */
const SIGN_IN_OVERLAP = 400;
const OUTPUT_BOUND = 256 * 1024;

/** The profile: `files` are the only programs that may start, and nothing may be opened or told what to do. */
const profile = (files: readonly string[]) =>
  [
    '(version 1)',
    '(allow default)',
    '(deny process-exec*)',
    `(allow process-exec* ${files.map((f) => `(literal ${JSON.stringify(f)})`).join(' ')})`,
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny mach-lookup (global-name-regex #"^com\\.apple\\.(lsd|coreservices)\\."))',
  ].join('\n');

/** An agy that NERV started in its sandbox, as noted while it ran. */
export interface AgyRun {
  pid: number;
  agy: string;
  started: number;
}

/**
 * The run notes itself, then becomes agy: a NERV killed at any moment leaves none that is not noted, and without its
 * note agy does not start. The words are fixed; everything else is an argument.
 */
const NOTE_THEN_RUN = 'umask 077; printf "%s%s}" "$2" "$$" > "$1" || exit 1; shift 2; exec "$@"';

export function endGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/** Replaced in tests, whose agy is a script and may run where there is no such sandbox. */
export interface AgySandbox {
  sandboxExec?: string;
  /** The programs agy may start: macOS's keychain command, where its sign-in is kept. */
  mayRun?: readonly string[];
  /** How NERV asks macOS what the canary reaches beside files (B-493-T19). */
  reach?: typeof askReach;
}

export interface AgyUsageCall extends AgySandbox {
  env: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Where the running agy is noted while it runs. */
  runFile?: string;
  /** Turns the command into one that notes itself for the job it is asked for. */
  noted?: (file: string, args: readonly string[]) => [string, string[]];
}

/**
 * What `agy usage --json` printed; it starts no conversation and uses no tokens. No terminal, and no way to open a
 * browser, as a signed-out agy does. `signed-out` as soon as it asks to sign in, `failed` for any other end.
 */
export function agyUsageOutput(agy: string, call: AgyUsageCall): Promise<{ text: string } | 'signed-out' | 'failed'> {
  const sandboxExec = call.sandboxExec ?? '/usr/bin/sandbox-exec';
  if (!existsSync(sandboxExec)) return Promise.resolve('failed');
  return new Promise((resolve) => {
    const command = [
      sandboxExec,
      '-p',
      profile([agy, ...(call.mayRun ?? ['/usr/bin/security'])]),
      agy,
      'usage',
      '--json',
    ];
    if (call.runFile) {
      const run: Omit<AgyRun, 'pid'> = { agy, started: Date.now() };
      // `{"agy":…,"started":…,"pid":`: the shell adds its own number, which agy keeps.
      const note = `${JSON.stringify(run).slice(0, -1)},"pid":`;
      command.unshift('/bin/sh', '-c', NOTE_THEN_RUN, 'sh', resolvePath(call.runFile), note);
    }
    const [file, ...args] = command as [string, ...string[]];
    const child = spawn(...(call.noted?.(file, args) ?? ([file, args] as const)), {
      cwd: tmpdir(),
      // Its updater would be another program, and one that outlives the asking.
      env: { ...call.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      // A process group of its own, with no terminal: ended whole.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let size = 0;
    let code: number | null = null;
    let settled = false;
    const settle = (answer: { text: string } | 'signed-out' | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      call.signal?.removeEventListener('abort', stop);
      if (child.pid && child.exitCode === null && child.signalCode === null) endGroup(child.pid);
      if (call.runFile) rmSync(call.runFile, { force: true });
      // Something that left the group may still hold them open.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(answer);
    };
    const answer = () => (code === 0 ? { text: stdout } : 'failed');
    const stop = () => settle('failed');
    const timer = setTimeout(() => settle(answer()), call.timeoutMs ?? 20_000);
    // Before anything else: a start that fails has no output to listen to.
    child.on('error', stop);
    child.on('exit', (status) => {
      code = status;
      // agy is over, and so is what it started; its output ends then too.
      if (child.pid) endGroup(child.pid);
    });
    child.on('close', () => settle(answer()));
    call.signal?.addEventListener('abort', stop, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream?.setEncoding('utf8').on('data', (piece: string) => {
        if (stream === child.stdout) stdout += piece;
        size += piece.length;
        if (SIGN_IN.test(tail + piece)) settle('signed-out');
        else if (size > OUTPUT_BOUND) stop();
        tail = (tail + piece).slice(-SIGN_IN_OVERLAP);
      });
    }
  });
}
