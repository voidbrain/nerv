/**
 * B-439-T09, B-492-T01: Antigravity's limits. `agy usage --json` starts no conversation and uses no tokens; NERV's
 * service runs it every few minutes and keeps the last reading in the data home, where the header's rings and the
 * queues read it. Only each window's id, length, share and reset are kept: the rest of what agy prints may name the
 * account. NERV keeps the reading itself, because the harness work-usage store takes only Claude's and Codex's.
 *
 * A signed-out agy opens the browser and asks for a code, so it runs under a macOS sandbox profile that lets it start
 * no other program but the keychain's and ask LaunchServices nothing. Where there is no such sandbox it does not run.
 */
import { spawn } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { gitCommandEnv, toolDirs } from './coding-job.ts';
import { scrubAgentEnv } from './coding-agents.ts';
import {
  AGY_OTHERS,
  readAllowances,
  readSnapshot,
  workUsageStore,
  type AgyNoReading,
  type AllowanceBucket,
  type AllowanceSnapshot,
} from './usage-allowance.ts';

export const AGY_USAGE_FILE = 'antigravity-usage.json';
export const AGY_USAGE_EVERY_MS = 5 * 60_000;
/** Signed out, it is asked again only after this. */
const SIGNED_OUT_MS = 60 * 60_000;
const OUTPUT_BOUND = 256 * 1024;

/** How the last asking went, and the newest reading of each group: `antigravity` (Gemini) and `AGY_OTHERS`. */
export interface AgyUsage {
  state: 'ok' | AgyNoReading;
  snapshots: AllowanceSnapshot[];
}

const STATES: readonly unknown[] = ['ok', 'missing', 'signed-out', 'no-share', 'failed'] satisfies AgyUsage['state'][];
const nothing = (state: AgyNoReading): AgyUsage => ({ state, snapshots: [] });

/** agy asks to sign in, in words or with a link. */
const SIGN_IN =
  /authentication required|authorization code|not (signed|logged) in|please (sign|log) in|https?:\/\/[^\s"]*(auth|login|signin)/i;
const refused = (text: string) => nothing(SIGN_IN.test(text) ? 'signed-out' : 'failed');

/** The windows NERV knows, in the order the rings show them. */
const WINDOWS: readonly (readonly [string, number])[] = [
  ['5h', 300],
  ['weekly', 10_080],
];
const GROUPS: readonly (readonly [string, string])[] = [
  ['antigravity', 'gemini-'],
  [AGY_OTHERS, '3p-'],
];

/** `agy usage --json` read strictly: one value that cannot be makes the whole answer unreadable, never a number. */
export function parseAgyUsage(stdout: string, now: Date): AgyUsage {
  let groups: unknown;
  try {
    const answer = JSON.parse(stdout) as { status?: unknown; command?: { data?: { groups?: unknown } } } | null;
    if (answer?.status !== 'SUCCESS') return refused(stdout);
    groups = answer.command?.data?.groups;
  } catch {
    return refused(stdout);
  }
  if (!Array.isArray(groups)) return nothing('failed');
  const buckets = (groups as ({ buckets?: unknown } | null)[]).flatMap((g) => g?.buckets ?? []) as ({
    id?: unknown;
    window?: unknown;
    remaining_fraction?: unknown;
    reset_time?: unknown;
  } | null)[];
  if (buckets.some((b) => typeof b?.id !== 'string')) return nothing('failed');
  const snapshots: AllowanceSnapshot[] = [];
  for (const [provider, prefix] of GROUPS) {
    const mine: AllowanceBucket[] = [];
    for (const [window, windowMinutes] of WINDOWS) {
      const found = buckets.filter((b) => (b!.id as string).startsWith(prefix) && b!.window === window);
      if (found.length > 1) return nothing('failed');
      const left = found[0]?.remaining_fraction;
      // agy leaves the share out when it does not know it.
      if (left === undefined) continue;
      if (typeof left !== 'number' || left < 0 || left > 1) return nothing('failed');
      mine.push({
        bucket: found[0]!.id as string,
        // Full only when nothing remains, whatever the rounding.
        usedPercent: left === 0 ? 100 : Math.min(99.99, Math.round((1 - left) * 10_000) / 100),
        windowMinutes,
        resetsAt: (found[0]!.reset_time ?? null) as string | null,
      });
    }
    if (!mine.length) continue;
    const snapshot = readSnapshot({ version: 1, provider, observedAt: now.toISOString(), buckets: mine });
    if (!snapshot) return nothing('failed');
    snapshots.push(snapshot);
  }
  return { state: snapshots.some((s) => s.provider === 'antigravity') ? 'ok' : 'no-share', snapshots };
}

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

/** agy's own file, looked for where the coding agents' adapter looks. */
function findAgy(path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    try {
      accessSync(join(dir, 'agy'), constants.X_OK);
      return realpathSync(join(dir, 'agy'));
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

export interface AskAgyOptions {
  env?: NodeJS.ProcessEnv;
  toolDirs?: readonly string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  sandboxExec?: string;
  /** The programs agy may start: macOS's keychain command, where its sign-in is kept. */
  mayRun?: readonly string[];
}

/** Asks agy once: no shell, no terminal, none of NERV's secrets, and no way to open a browser. */
export function askAgy(options: AskAgyOptions = {}): Promise<AgyUsage> {
  const base = options.env ?? process.env;
  const env = scrubAgentEnv(gitCommandEnv(base, options.toolDirs ?? toolDirs(base.HOME)));
  const agy = findAgy(env.PATH ?? '');
  if (!agy) return Promise.resolve(nothing('missing'));
  const sandboxExec = options.sandboxExec ?? '/usr/bin/sandbox-exec';
  if (!existsSync(sandboxExec)) return Promise.resolve(nothing('failed'));
  return new Promise((resolve) => {
    const child = spawn(
      sandboxExec,
      ['-p', profile([agy, ...(options.mayRun ?? ['/usr/bin/security'])]), agy, 'usage', '--json'],
      {
        cwd: tmpdir(),
        // Its updater would be another program, and one that outlives the asking.
        env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        // A process group of its own, with no terminal: ended whole.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    let ended: AgyUsage | undefined;
    const end = (usage: AgyUsage) => {
      ended ??= usage;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    };
    const heard = () => {
      if (SIGN_IN.test(stdout) || SIGN_IN.test(stderr)) end(nothing('signed-out'));
      else if (stdout.length + stderr.length > OUTPUT_BOUND) end(nothing('failed'));
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
      heard();
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
      heard();
    });
    const stop = () => end(nothing('failed'));
    const timer = setTimeout(stop, options.timeoutMs ?? 20_000);
    options.signal?.addEventListener('abort', stop, { once: true });
    const done = (usage: AgyUsage) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      resolve(ended ?? usage);
    };
    child.on('error', () => done(nothing('failed')));
    child.on('close', (code) => done(code === 0 ? parseAgyUsage(stdout, new Date()) : nothing('failed')));
  });
}

/** The last reading kept in the data home; null when there is none. */
export function readAgyUsage(home: string | undefined): AgyUsage | null {
  if (!home) return null;
  try {
    const kept = JSON.parse(readFileSync(join(home, AGY_USAGE_FILE), 'utf8')) as AgyUsage;
    if (!STATES.includes(kept.state)) return null;
    return { state: kept.state, snapshots: kept.snapshots.map(readSnapshot).filter((s) => s !== null) };
  } catch {
    return null;
  }
}

/** Every provider's newest reading, for the queues and doctor: the harness store's and Antigravity's. */
export function allowanceReadings(home: string | undefined): AllowanceSnapshot[] {
  let stored: AllowanceSnapshot[] = [];
  try {
    stored = readAllowances(workUsageStore());
  } catch {
    // No harness store on this machine.
  }
  return [...stored, ...(readAgyUsage(home)?.snapshots ?? [])];
}

/** Asks now and then every few minutes, the next time only after an answer. Returns its stop. */
export function startAgyUsage(
  home: string,
  {
    ask = (signal) => askAgy({ signal }),
    everyMs = AGY_USAGE_EVERY_MS,
    signedOutMs = SIGNED_OUT_MS,
  }: { ask?: (signal: AbortSignal) => Promise<AgyUsage>; everyMs?: number; signedOutMs?: number } = {},
): () => void {
  const file = join(home, AGY_USAGE_FILE);
  const stopped = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const pass = async () => {
    let wait = everyMs;
    try {
      const usage = await ask(stopped.signal);
      if (stopped.signal.aborted) return;
      if (usage.state === 'signed-out') wait = signedOutMs;
      // An asking that failed says nothing about the limits: the last reading stays, with its own time.
      const kept = usage.state === 'failed' ? (readAgyUsage(home)?.snapshots ?? []) : usage.snapshots;
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(
        temporary,
        JSON.stringify({ state: usage.state, snapshots: kept.map((s) => ({ version: 1, ...s })) }),
        { mode: 0o600 },
      );
      renameSync(temporary, file);
    } catch (e) {
      console.error(`Antigravity usage not kept: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
    }
    timer = setTimeout(() => void pass(), wait).unref();
  };
  // A restart does not shorten the pause after a sign-out.
  const pause = readAgyUsage(home)?.state === 'signed-out' ? statSync(file).mtimeMs + signedOutMs - Date.now() : 0;
  if (pause > 0) timer = setTimeout(() => void pass(), pause).unref();
  else void pass();
  return () => {
    stopped.abort();
    clearTimeout(timer);
  };
}
