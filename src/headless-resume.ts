import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { onStopSignal } from './stop-signals.ts';
import { DescendantTracker, endAgent, endWithin, type KnownProcess, SLOW_PS_MS } from './process-tree.ts';
import type {
  ResumeAttemptOutcome,
  ResumeAvailabilityCheck,
  ResumeEngineDeps,
  ResumeIntent,
  ResumeIntentStore,
  ResumeJobIdentity,
} from './resume-intent.ts';

export interface HeadlessResumeTarget {
  agent: 'claude' | string;
  sessionId: string;
  repoPath: string;
  branch: string;
  prompt?: string;
}

export interface HeadlessResumeExecResult {
  stdout: string;
  costUsd?: number;
}

export type HeadlessExecFn = (
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
) => HeadlessResumeExecResult | Promise<HeadlessResumeExecResult>;

export interface HeadlessResumeOptions {
  owner: string;
  now?: number;
  timeoutMs?: number;
  /** How long a stopped session has to end by itself; default 5 seconds. */
  stopGraceMs?: number;
  /** NERV is stopping: the running session is ended too. */
  signal?: AbortSignal;
  /** Asked a second time: what still runs is killed at once. */
  force?: AbortSignal;
  /** How long the last look at the process table may take when NERV stops; 10 seconds. */
  lastLookMs?: number;
  /**
   * When that look does not come in time, the program is held for the next start of NERV, which finds what it started
   * and ends all of it: only for the service, which starts again. Otherwise it is killed with what is known of it.
   */
  holdUnseen?: boolean;
  /** `/bin/ps`, another in tests. */
  psPath?: string;
  /** The program has started. */
  onStart?: () => void;
  /** B-608-T04: where a running program is written down, for a NERV that starts after a crash. */
  runs?: Pick<ResumeIntentStore, 'noteRun' | 'clearRun'>;
  checkAvailability?: (intent: ResumeIntent) => Promise<ResumeAvailabilityCheck> | ResumeAvailabilityCheck;
  getBranch?: (repoPath: string) => string | null;
  sessionExists?: (target: HeadlessResumeTarget) => boolean;
  execFn?: HeadlessExecFn;
  notifyOutcome?: (intent: ResumeIntent, message: string) => Promise<void> | void;
}

const DEFAULT_PROMPT = 'Continue the interrupted task from the last checkpoint.';
const DEFAULT_TIMEOUT_MS = 300_000;
/** How long a stopped session and what it started have to end by themselves. */
const STOP_GRACE_MS = 5000;
/**
 * The same while NERV stops. macOS kills the service 5 seconds after its signal, and the end is written down and told
 * after this and one last look at the process table (`lastLookMs`).
 */
const ABORT_GRACE_MS = 1500;
const MAX_OUTPUT = 4 << 20;

const duration = (ms: number): string => {
  const [n, unit] = ms < 60_000 ? [Math.round(ms / 1000), 'second'] : [Math.round(ms / 60_000), 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

export function computeHeadlessResumeFingerprint(target: HeadlessResumeTarget): string {
  return `${target.agent}:${target.repoPath}:${target.branch}:${target.sessionId}`;
}

/**
 * B-614: whether a folder is, or is in, a coding job's worktree (`<repo>.worktrees/job-<id>`). A session is never resumed
 * there by its command alone: it would run without the job's sandbox and limits, on settings the job may have written.
 */
export function inJobWorktree(path: string): boolean {
  const within = (p: string) => /\.worktrees[\\/]job-[^\\/]+([\\/]|$)/i.test(p);
  try {
    return within(resolve(path)) || within(realpathSync.native(path));
  } catch {
    return within(resolve(path));
  }
}

const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
/** Throws unless a session can be kept: its ID (also a file's name), its absolute folder and its branch. */
export function checkSession(session: { sessionId: string; repoPath: string; branch: string }): void {
  if (typeof session.sessionId !== 'string' || !SAFE_SESSION_ID.test(session.sessionId))
    throw new Error('Invalid session ID.');
  if (typeof session.repoPath !== 'string' || !isAbsolute(session.repoPath))
    throw new Error('The repository path must be absolute.');
  if (typeof session.branch !== 'string' || !session.branch.trim() || session.branch.length > 255)
    throw new Error('A branch name is required.');
}

export const JOB_WORKTREE_REFUSED =
  'the folder is a coding job’s worktree, where only the job itself goes on; ask for changes on its page';

function defaultGetBranch(repoPath: string): string | null {
  if (!existsSync(repoPath)) return null;
  try {
    return (
      execFileSync('git', ['-C', repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf8',
      }).trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * B-608: how a resume that did not finish ended. `ran`: the program was started, so its work may be half done. The
 * message goes to the owner and into the database: fixed words, a code or a signal's name, never the command, which
 * holds the owner's prompt, or what the program wrote.
 */
export class ResumeRunError extends Error {
  readonly ran: boolean;
  constructor(message: string, ran: boolean) {
    super(message);
    this.ran = ran;
  }
}

// Claude Code 2.1.358 also says "You've hit your limit" and "You've reached your Fable limit for this week"; a fast limit
// only makes it slower, and of a busy server it says "not your usage limit".
const AT_LIMIT =
  /(?<!not your )\b(usage|session|weekly) limit\b|\byou['’]ve (hit|reached) your (?!fast )(\w+ )?limit\b/i;
/** The program's own words that its usage limit is reached (F-090-T14). */
export const saysLimit = (text: string): boolean => AT_LIMIT.test(text);
/** The same for a run that ended well: only when it says nothing before them, as its answer may be about a limit. */
export const saysOnlyLimit = (text: string): boolean =>
  new RegExp(`^(claude ai )?(${AT_LIMIT.source})`, 'i').test(text.trim());

const startFailure = (bin: string, err: unknown): ResumeRunError => {
  const code = (err as NodeJS.ErrnoException).code;
  return new ResumeRunError(
    code === 'ENOENT' ? `${bin} is not installed or not on PATH` : `${bin} could not start (${code ?? 'no code'})`,
    false,
  );
};

/** How a program ended: its exit code, or the signal that ended it; `stopped`: why NERV did. */
export interface ProgramEnd {
  readonly stdout: string;
  /** Its last part. */
  readonly stderr: string;
  readonly code: number | null;
  readonly by: NodeJS.Signals | null;
  readonly stopped?: string;
}

/** What is told of an end that is no success, in fixed words; null for a success. */
export const badEnd = ({ stopped, by, code }: Pick<ProgramEnd, 'stopped' | 'by' | 'code'>): string | null =>
  stopped ?? (by ? `ended by the signal ${by}` : code === 0 ? null : `ended with exit code ${code}`);

/**
 * For a command that resumes sessions: Ctrl-C does not reach their process groups, so the first one ends them, and a
 * second one kills them at once and then ends the command.
 */
export function stopWithCommand(): { signal: AbortSignal; force: AbortSignal } {
  const [stopping, force] = [new AbortController(), new AbortController()];
  const stop = onStopSignal(
    () => {
      console.error('Stopping: a resumed session has 2 seconds to end. Press Ctrl-C again to end it at once.');
      stopping.abort();
    },
    () => {
      force.abort();
      setTimeout(() => process.exit(130), 1000).unref();
    },
  );
  for (const by of ['SIGINT', 'SIGTERM'] as const) process.on(by, stop);
  return { signal: stopping.signal, force: force.signal };
}

/** What a run needs to be stopped and to be found again: `onProcesses` gets null once nothing of it is left. */
export interface RunOptions extends Pick<
  HeadlessResumeOptions,
  'stopGraceMs' | 'signal' | 'force' | 'lastLookMs' | 'holdUnseen' | 'psPath' | 'onStart'
> {
  onProcesses?: (pid: number, processes: readonly KnownProcess[] | null, self?: KnownProcess) => void;
}

/** Writes the program that resumes `intentId` down in `runs` as long as it runs. */
export const noteIn =
  (runs: HeadlessResumeOptions['runs'], intentId: string): NonNullable<RunOptions['onProcesses']> =>
  (pid, processes, self) => {
    if (processes === null) runs?.clearRun(intentId);
    else runs?.noteRun({ intentId, pid, processes, owner: self ?? [process.pid, null] });
  };

/**
 * Runs a coding agent for a resume; rejects with a ResumeRunError when it cannot start.
 * Asynchronous, so a long resume never blocks the process that runs it (the scheduler during `serve`, F-090-T04). The
 * program leads a process group of its own, so that a stop ends it with everything it started, also when it ignores the
 * first signal (B-608, as coding jobs do since B-591).
 */
export function runProgram(
  bin: string,
  args: readonly string[],
  cwd: string | undefined,
  timeoutMs: number,
  {
    stopGraceMs = STOP_GRACE_MS,
    signal,
    force,
    lastLookMs,
    holdUnseen = false,
    psPath = '/bin/ps',
    onStart,
    onProcesses,
  }: RunOptions,
): Promise<ProgramEnd> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ResumeRunError('NERV was stopping', false));
    const windows = process.platform === 'win32';
    let child: ChildProcess;
    try {
      child = spawn(bin, [...args], { cwd, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return reject(startFailure(bin, err));
    }
    const { pid } = child;
    if (pid !== undefined) onStart?.();
    let stdout = '';
    let stderr = '';
    let stopped: string | undefined;
    let endedAt: number | undefined;
    // The run goes on when it cannot be written down.
    const note: NonNullable<typeof onProcesses> = (...run) => {
      try {
        onProcesses?.(...run);
      } catch {
        console.error('A resumed session could not be written down.');
      }
    };
    let tracker: DescendantTracker | undefined;
    if (pid !== undefined && !windows) {
      note(pid, []);
      const runs = () => child.exitCode === null && child.signalCode === null;
      const group = {
        get endedAt() {
          return endedAt;
        },
      };
      const onChange = (processes: KnownProcess[], self: KnownProcess) => note(pid, processes, self);
      tracker = new DescendantTracker(pid, psPath, runs, {
        intervalMs: 1000,
        psTimeoutMs: SLOW_PS_MS,
        group,
        onChange,
      });
    }
    let settle: () => void = () => {};
    const ended = new Promise<void>((done) => (settle = done));
    // What NERV cannot find may still hold the output: that is let go, so that the resume ends.
    const letGo = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle();
    };
    const stop = (why: string) => {
      if (stopped !== undefined) return;
      stopped = why;
      if (windows) {
        child.kill();
        settle();
      } else
        // What only this tracker saw goes with it: a program in a group of its own whose parent has ended.
        void endAgent(child, stopGraceMs, undefined, () => endedAt, tracker?.seen()).then(letGo, letGo);
    };
    const timer = setTimeout(() => stop(`cut off at its time limit of ${duration(timeoutMs)}`), timeoutMs);
    /** Something of it may be left: it stays written down for the next start. */
    let left = false;
    // Also while it is being ended at its time limit, which can take longer than NERV has.
    const onAbort = () => {
      if (!tracker) return stop('stopped, because NERV was stopping');
      stopped ??= 'stopped, because NERV was stopping';
      void endWithin(child, tracker, Math.min(stopGraceMs, ABORT_GRACE_MS), force, lastLookMs, holdUnseen).then(
        (all) => {
          left = !all;
          if (tracker?.held) stopped = 'held, because NERV was stopping; it is ended when NERV starts again';
          letGo();
          if (all) return;
          // It may be held, and then does not end now.
          child.unref();
          finish(child.exitCode, child.signalCode);
        },
        letGo,
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      tracker?.stop();
    };
    child.stdout?.setEncoding('utf8').on('data', (d: string) => {
      if (stopped !== undefined) return;
      stdout += d;
      if (stdout.length > MAX_OUTPUT) stop('stopped because it wrote too much');
    });
    // Read only for the limit's words: its end is enough.
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (stderr = (stderr + d).slice(-10_000)));
    child.once('exit', () => (endedAt = Date.now()));
    child.once('error', (err) => {
      done();
      reject(startFailure(bin, err));
    });
    const finish = (code: number | null, by: NodeJS.Signals | null) => {
      done();
      if (pid !== undefined && !left) note(pid, null);
      resolve({ stdout, stderr, code, by, ...(stopped !== undefined ? { stopped } : {}) });
    };
    child.once('close', (code, by) => {
      if (stopped === undefined) finish(code, by);
      else void ended.then(() => finish(code, by));
    });
  });
}

async function runHeadless(...run: Parameters<typeof runProgram>): Promise<HeadlessResumeExecResult> {
  const end = await runProgram(...run);
  const bad = badEnd(end);
  if (bad === null) return { stdout: end.stdout };
  const limited = end.stopped === undefined && (saysLimit(end.stdout) || saysLimit(end.stderr));
  throw new ResumeRunError(limited ? `ended at its usage limit again (${bad.replace('ended ', '')})` : bad, true);
}

/**
 * Rechecks worktree existence, git branch, and session availability before headless resume (F-090-T02).
 * Returning null causes `runResumeEngineTick` to fail closed (needs-attention) without spawning.
 */
export function verifyHeadlessResumeIdentity(
  target: HeadlessResumeTarget,
  options: Pick<HeadlessResumeOptions, 'getBranch' | 'sessionExists'> = {},
): ResumeJobIdentity | null {
  if (!existsSync(target.repoPath)) return null;
  const currentBranch = (options.getBranch ?? defaultGetBranch)(target.repoPath);
  if (!currentBranch || currentBranch !== target.branch) return null;
  if (options.sessionExists && !options.sessionExists(target)) return null;
  return {
    targetId: target.sessionId,
    targetFingerprint: computeHeadlessResumeFingerprint(target),
    stillActive: true,
  };
}

/**
 * Executes a supported headless coding-agent CLI resume once inside the recorded worktree (F-090-T02).
 */
export async function executeHeadlessResume(
  target: HeadlessResumeTarget,
  options: Pick<HeadlessResumeOptions, 'execFn' | 'timeoutMs'> & RunOptions = {},
): Promise<ResumeAttemptOutcome> {
  if (target.agent !== 'claude') {
    return {
      kind: 'failed',
      reason: `Unsupported headless resume agent "${target.agent}" (requires verified CLI capability check).`,
      retryable: false,
    };
  }
  if (inJobWorktree(target.repoPath)) return { kind: 'failed', reason: JOB_WORKTREE_REFUSED, retryable: false };
  const args = ['-p', '--resume', target.sessionId, target.prompt?.trim() || DEFAULT_PROMPT];
  const execFn: HeadlessExecFn =
    options.execFn ?? ((bin, args, cwd, timeoutMs) => runHeadless(bin, args, cwd, timeoutMs, options));
  try {
    const result = await execFn('claude', args, target.repoPath, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    return {
      kind: 'resumed',
      detail: {
        agent: target.agent,
        sessionId: target.sessionId,
        repoPath: target.repoPath,
        branch: target.branch,
        output: result.stdout.trim(),
        ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
      },
    };
  } catch (err) {
    if (err instanceof ResumeRunError && !err.ran && options.signal?.aborted) return { kind: 'not-started' };
    // Another error's message may quote the command, so only what is known of it is told.
    const { message, ran } =
      err instanceof ResumeRunError
        ? err
        : new ResumeRunError(saysLimit(String(err)) ? 'ended: usage limit reached again' : 'ended with an error', true);
    return { kind: 'failed', reason: message, retryable: false, detail: { ran } };
  }
}

/**
 * Builds `ResumeEngineDeps` for `runResumeEngineTick` backed by headless coding-agent targets (F-090-T02).
 */
export function createHeadlessResumeDeps(
  targets: ReadonlyMap<string, HeadlessResumeTarget>,
  options: HeadlessResumeOptions,
): ResumeEngineDeps {
  return {
    owner: options.owner,
    now: options.now,
    // Once NERV stops, the sessions still waiting keep their one attempt.
    accepts: (intent) => targets.has(intent.id) && !options.signal?.aborted,
    stopping: () => options.signal?.aborted === true,
    checkAvailability: options.checkAvailability ?? (() => ({ available: true })),
    verifyIdentity: (intent) => {
      const target = targets.get(intent.id);
      if (!target) return null;
      return verifyHeadlessResumeIdentity(target, options);
    },
    executeResume: (intent) => {
      const target = targets.get(intent.id);
      if (!target) {
        return { kind: 'failed', reason: `Missing headless resume target for intent ${intent.id}`, retryable: false };
      }
      return executeHeadlessResume(target, { ...options, onProcesses: noteIn(options.runs, intent.id) });
    },
    notifyOutcome: options.notifyOutcome,
  };
}
