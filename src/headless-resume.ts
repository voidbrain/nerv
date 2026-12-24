import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { endAgent } from './process-tree.ts';
import type {
  ResumeAttemptOutcome,
  ResumeAvailabilityCheck,
  ResumeEngineDeps,
  ResumeIntent,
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
  /** The program has started. */
  onStart?: () => void;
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
/** The same while NERV stops, which waits for it (src/process-client.ts). */
const ABORT_GRACE_MS = 1000;
const MAX_OUTPUT = 4 << 20;

const duration = (ms: number): string => {
  const [n, unit] = ms < 60_000 ? [Math.round(ms / 1000), 'second'] : [Math.round(ms / 60_000), 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
};

export function computeHeadlessResumeFingerprint(target: HeadlessResumeTarget): string {
  return `${target.agent}:${target.repoPath}:${target.branch}:${target.sessionId}`;
}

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

const AT_LIMIT = /\b(usage|session) limit\b/i;
/** The program's own words that its usage limit is reached (F-090-T14). */
export const saysLimit = (text: string): boolean => AT_LIMIT.test(text);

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

/** The signal of a command that resumes sessions: Ctrl-C does not reach their process groups, so it ends them. */
export function stopWithCommand(): AbortSignal {
  const stopping = new AbortController();
  for (const by of ['SIGINT', 'SIGTERM'] as const) process.once(by, () => stopping.abort());
  return stopping.signal;
}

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
  { stopGraceMs = STOP_GRACE_MS, signal, onStart }: Pick<HeadlessResumeOptions, 'stopGraceMs' | 'signal' | 'onStart'>,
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
    if (child.pid !== undefined) onStart?.();
    let stdout = '';
    let stderr = '';
    let stopped: string | undefined;
    let ended: Promise<void> = Promise.resolve();
    let endedAt: number | undefined;
    const stop = (why: string, graceMs = stopGraceMs) => {
      if (stopped !== undefined) return;
      stopped = why;
      if (windows) child.kill();
      else
        // What NERV cannot find may still hold the output: that is let go, so that the resume ends.
        ended = endAgent(child, graceMs, undefined, endedAt).finally(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
        });
    };
    const timer = setTimeout(() => stop(`cut off at its time limit of ${duration(timeoutMs)}`), timeoutMs);
    const onAbort = () => stop('stopped, because NERV was stopping', Math.min(stopGraceMs, ABORT_GRACE_MS));
    signal?.addEventListener('abort', onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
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
    child.once('close', (code, by) => {
      done();
      void ended.then(
        () => resolve({ stdout, stderr, code, by, ...(stopped !== undefined ? { stopped } : {}) }),
        reject,
      );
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
  options: Pick<HeadlessResumeOptions, 'execFn' | 'timeoutMs' | 'stopGraceMs' | 'signal' | 'onStart'> = {},
): Promise<ResumeAttemptOutcome> {
  if (target.agent !== 'claude') {
    return {
      kind: 'failed',
      reason: `Unsupported headless resume agent "${target.agent}" (requires verified CLI capability check).`,
      retryable: false,
    };
  }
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
      return executeHeadlessResume(target, options);
    },
    notifyOutcome: options.notifyOutcome,
  };
}
