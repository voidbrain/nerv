/**
 * B-439-T09, B-492-T01: Antigravity's limits. `agy usage --json` starts no conversation and uses no tokens; NERV's
 * service runs it every few minutes and keeps the last reading in the data home, where the header's rings and the
 * queues read it. Only each window's id, length, share and reset are kept: the rest of what agy prints may name the
 * account. NERV keeps the reading itself, because the harness work-usage store takes only Claude's and Codex's.
 *
 * A signed-out agy opens the browser and asks for a code, so it runs under a macOS sandbox profile that lets it start
 * no other program but the keychain's and ask LaunchServices nothing. Where there is no such sandbox it does not run.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve as resolvePath } from 'node:path';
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
/** The agy now running, so that the next start can end one that a killed NERV left behind. */
const AGY_RUN_FILE = 'antigravity-usage.pid';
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
  /authentication required|authorization code|not (signed|logged) in|please (sign|log) in|https?:\/\/[^\s"]{0,300}(auth|login|signin)/i;
/** Longer than anything SIGN_IN matches: what a new piece of output is searched together with. */
const SIGN_IN_OVERLAP = 400;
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
    const unknown: NonNullable<AllowanceSnapshot['unknown']> = [];
    for (const [window, windowMinutes] of WINDOWS) {
      const found = buckets.filter((b) => (b!.id as string).startsWith(prefix) && b!.window === window);
      if (found.length > 1) return nothing('failed');
      if (!found[0]) continue;
      const left = found[0].remaining_fraction;
      const named = {
        bucket: found[0].id as string,
        windowMinutes,
        resetsAt: (found[0].reset_time ?? null) as string | null,
      };
      // agy may leave a share out because it is zero: the window is not known, and never dropped or taken as free.
      if (left === undefined) {
        unknown.push(named);
        continue;
      }
      if (typeof left !== 'number' || left < 0 || left > 1) return nothing('failed');
      mine.push({
        ...named,
        // Full only when nothing remains, whatever the rounding.
        usedPercent: left === 0 ? 100 : Math.min(99.99, Math.round((1 - left) * 10_000) / 100),
      });
    }
    // With no share and no reset ahead agy said nothing about this group.
    if (!mine.length && !unknown.some((w) => Date.parse(w.resetsAt ?? '') > now.getTime())) continue;
    const snapshot = readSnapshot({
      version: 1,
      provider,
      observedAt: now.toISOString(),
      buckets: mine,
      ...(unknown.length ? { unknown } : {}),
    });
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
  /** Where the running agy is noted while it runs. */
  runFile?: string;
}

/**
 * The run notes itself, then becomes agy: a NERV killed at any moment leaves none that is not noted, and without its
 * note agy does not start. The words are fixed; everything else is an argument.
 */
const NOTE_THEN_RUN = 'umask 077; printf "%s%s}" "$2" "$$" > "$1" || exit 1; shift 2; exec "$@"';

/** Asks agy once: no terminal, none of NERV's secrets, and no way to open a browser. */
export function askAgy(options: AskAgyOptions = {}): Promise<AgyUsage> {
  const base = options.env ?? process.env;
  const env = scrubAgentEnv(gitCommandEnv(base, options.toolDirs ?? toolDirs(base.HOME)));
  const agy = findAgy(env.PATH ?? '');
  if (!agy) return Promise.resolve(nothing('missing'));
  const sandboxExec = options.sandboxExec ?? '/usr/bin/sandbox-exec';
  if (!existsSync(sandboxExec)) return Promise.resolve(nothing('failed'));
  return new Promise((resolve) => {
    const command = [
      sandboxExec,
      '-p',
      profile([agy, ...(options.mayRun ?? ['/usr/bin/security'])]),
      agy,
      'usage',
      '--json',
    ];
    if (options.runFile) {
      const run: Omit<AgyRun, 'pid'> = { agy, started: Date.now() };
      // `{"agy":…,"started":…,"pid":`: the shell adds its own number, which agy keeps.
      const note = `${JSON.stringify(run).slice(0, -1)},"pid":`;
      command.unshift('/bin/sh', '-c', NOTE_THEN_RUN, 'sh', resolvePath(options.runFile), note);
    }
    const child = spawn(command[0]!, command.slice(1), {
      cwd: tmpdir(),
      // Its updater would be another program, and one that outlives the asking.
      env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      // A process group of its own, with no terminal: ended whole.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let size = 0;
    let code: number | null = null;
    let settled = false;
    const settle = (usage: AgyUsage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      if (child.pid && child.exitCode === null && child.signalCode === null) endGroup(child.pid);
      if (options.runFile) rmSync(options.runFile, { force: true });
      // Something that left the group may still hold them open.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(usage);
    };
    const answer = () => (code === 0 ? parseAgyUsage(stdout, new Date()) : nothing('failed'));
    const stop = () => settle(nothing('failed'));
    const timer = setTimeout(() => settle(answer()), options.timeoutMs ?? 20_000);
    // Before anything else: a start that fails has no output to listen to.
    child.on('error', stop);
    child.on('exit', (status) => {
      code = status;
      // agy is over, and so is what it started; its output ends then too.
      if (child.pid) endGroup(child.pid);
    });
    child.on('close', () => settle(answer()));
    options.signal?.addEventListener('abort', stop, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      let tail = '';
      stream?.setEncoding('utf8').on('data', (piece: string) => {
        if (stream === child.stdout) stdout += piece;
        size += piece.length;
        if (SIGN_IN.test(tail + piece)) settle(nothing('signed-out'));
        else if (size > OUTPUT_BOUND) stop();
        tail = (tail + piece).slice(-SIGN_IN_OVERLAP);
      });
    }
  });
}

/** An agy that NERV started in its sandbox, as noted while it ran. */
interface AgyRun {
  pid: number;
  agy: string;
  started: number;
}

function endGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/**
 * Ends the agy that a NERV killed hard left running, and what it started. Only sandboxed runs are noted, and the
 * number may be another program's by now: the whole group must be agy's own file and the keychain's
 * command, started when the note says.
 */
function endLeftAgy(runFile: string): void {
  let run: AgyRun;
  try {
    run = JSON.parse(readFileSync(runFile, 'utf8')) as AgyRun;
  } catch {
    return; // No run was cut short.
  }
  rmSync(runFile, { force: true });
  if (!Number.isSafeInteger(run.pid) || run.pid <= 1 || !run.agy) return;
  const rows = execFileSync('/bin/ps', ['-axww', '-o', 'pgid=,lstart=,command='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 10_000,
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    // "  123 Tue Jan  8 10:00:00 2030     /path/agy usage --json"
    .map((l) => /^\s*(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && Number(m[1]) === run.pid) as RegExpExecArray[];
  const isAgy = (command: string) => ` ${command} `.includes(` ${run.agy} `);
  const own = rows.every(([, , started, command]) => {
    const after = Date.parse(started!) - run.started;
    return after > -5_000 && after < 60_000 && (isAgy(command!) || /^(\/usr\/bin\/)?security( |$)/.test(command!));
  });
  if (own && rows.some((m) => isAgy(m[3]!))) endGroup(run.pid);
}

/** The last reading kept in the data home; null when there is none. */
export function readAgyUsage(home: string | undefined): AgyUsage | null {
  if (!home) return null;
  try {
    const kept = JSON.parse(readFileSync(join(home, AGY_USAGE_FILE), 'utf8')) as AgyUsage;
    if (!STATES.includes(kept.state)) return null;
    return { state: kept.state, snapshots: kept.snapshots.flatMap((s) => readSnapshot({ version: 1, ...s }) ?? []) };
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
    ask = (signal) => askAgy({ signal, runFile: join(home, AGY_RUN_FILE) }),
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
      writeFileSync(temporary, JSON.stringify({ state: usage.state, snapshots: kept }), { mode: 0o600 });
      renameSync(temporary, file);
    } catch (e) {
      console.error(`Antigravity usage not kept: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
    }
    timer = setTimeout(() => void pass(), wait).unref();
  };
  try {
    endLeftAgy(join(home, AGY_RUN_FILE));
  } catch (e) {
    console.error(`Antigravity left over not looked for: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  // A restart does not shorten the pause after a sign-out.
  const pause = readAgyUsage(home)?.state === 'signed-out' ? statSync(file).mtimeMs + signedOutMs - Date.now() : 0;
  if (pause > 0) timer = setTimeout(() => void pass(), pause).unref();
  else void pass();
  return () => {
    stopped.abort();
    clearTimeout(timer);
  };
}
