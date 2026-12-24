import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseAgentOutput } from './coding-agents.ts';
import {
  badEnd,
  type HeadlessResumeOptions,
  inJobWorktree,
  JOB_WORKTREE_REFUSED,
  noteIn,
  ResumeRunError,
  type RunOptions,
  runProgram,
  saysLimit,
} from './headless-resume.ts';
import type {
  ResumeAttemptOutcome,
  ResumeAvailabilityCheck,
  ResumeEngineDeps,
  ResumeIntent,
  ResumeJobIdentity,
} from './resume-intent.ts';

export const VSCODE_CLAUDE_INFEASIBILITY_NOTE =
  'Observed anthropic.claude-code-2.1.325 exposes only UI focus/open commands (claude-vscode.editor.openLast, reopenClosedSession) with no public session-ID resume API; headless resumption uses supported `claude --resume <session-id> -p ... --output-format json` CLI.';

export interface ClaudeCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** B-608-T02: it did not end by itself, or never started (`ran` false): what its output says does not count. */
  readonly broken?: { readonly reason: string; readonly ran: boolean };
}

export type ClaudeCommandRunner = (
  bin: string,
  args: readonly string[],
  options?: { cwd?: string; timeoutMs?: number } & Pick<RunOptions, 'onProcesses'>,
) => Promise<ClaudeCommandResult>;

export interface ClaudeResumeTargetMetadata {
  readonly sessionId?: string;
  readonly sessionFile?: string;
  readonly cwd?: string;
  readonly resumePrompt?: string;
  readonly uiOnly?: boolean;
}

export interface ClaudeResumeAdapterOptions {
  readonly claudeBin?: string;
  readonly resumePrompt?: string;
  readonly timeoutMs?: number;
  /** How long a stopped session has to end by itself. */
  readonly stopGraceMs?: number;
  /** The command that runs it is stopping. */
  readonly signal?: AbortSignal;
  /** Asked a second time: what still runs is killed at once. */
  readonly force?: AbortSignal;
  readonly runs?: HeadlessResumeOptions['runs'];
  readonly runner?: ClaudeCommandRunner;
  readonly readSessionFile?: (path: string) => string | null;
  readonly resolveTarget?: (intent: ResumeIntent) => ClaudeResumeTargetMetadata;
}

const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;

export function computeClaudeSessionFingerprint(sessionId: string, content: string, cwd = ''): string {
  return createHash('sha256').update(`${sessionId}\n${cwd}\n${content}`).digest('hex');
}

/** B-608-T02: the run of src/headless-resume.ts, which ends a program with everything it started. */
const defaultRunner =
  (options: Pick<ClaudeResumeAdapterOptions, 'stopGraceMs' | 'signal' | 'force'>): ClaudeCommandRunner =>
  async (bin, args, { cwd, timeoutMs = 60_000, onProcesses } = {}) => {
    try {
      const end = await runProgram(bin, args, cwd, timeoutMs, { ...options, ...(onProcesses ? { onProcesses } : {}) });
      const { stdout, stderr, code } = end;
      const reason = code === null || end.stopped !== undefined ? badEnd(end) : null;
      return { exitCode: code ?? 1, stdout, stderr, ...(reason ? { broken: { reason, ran: true } } : {}) };
    } catch (err) {
      if (!(err instanceof ResumeRunError)) throw err;
      return { exitCode: 1, stdout: '', stderr: '', broken: { reason: err.message, ran: err.ran } };
    }
  };

const LIMIT = /\b(rate|usage|token)[_ ]?limit/i;

/** What `--output-format json` printed, as coding jobs read it; null when it does not say how it went (`is_error`). */
function claudeResult(stdout: string): { ok: boolean; text: string } | null {
  try {
    const { is_error: failed } = JSON.parse(stdout) as { is_error?: unknown };
    return typeof failed === 'boolean' ? parseAgentOutput('claude', stdout) : null;
  } catch {
    return null;
  }
}

function defaultReadSessionFile(path: string): string | null {
  if (!existsSync(path)) return null;
  return readFileSync(path, 'utf8');
}

/**
 * F-012-T03: Supported-API adapter for resuming a paused Claude Code session via
 * `claude --resume <session-id> -p <prompt> --output-format json`.
 * Refuses VS Code UI-only targets because `anthropic.claude-code` exposes no public
 * extension API to target a specific session ID.
 */
export class ClaudeCodeResumeAdapter {
  private readonly claudeBin: string;
  private readonly defaultPrompt: string;
  private readonly timeoutMs: number;
  private readonly signal: AbortSignal | undefined;
  private readonly runs: HeadlessResumeOptions['runs'];
  private readonly runner: ClaudeCommandRunner;
  private readonly readSessionFile: (path: string) => string | null;
  private readonly resolveTarget: (intent: ResumeIntent) => ClaudeResumeTargetMetadata;

  constructor(options: ClaudeResumeAdapterOptions = {}) {
    this.claudeBin = options.claudeBin ?? 'claude';
    this.defaultPrompt = options.resumePrompt ?? 'Continue the paused task.';
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.runner = options.runner ?? defaultRunner(options);
    this.signal = options.signal;
    this.runs = options.runs;
    this.readSessionFile = options.readSessionFile ?? defaultReadSessionFile;
    this.resolveTarget =
      options.resolveTarget ??
      ((intent) => ({
        sessionId: intent.targetId,
      }));
  }

  toEngineDeps(
    owner: string,
    options?: { now?: number; notifyOutcome?: ResumeEngineDeps['notifyOutcome'] },
  ): ResumeEngineDeps {
    return {
      owner,
      now: options?.now,
      // Once the command stops, the sessions still waiting are left as they are.
      accepts: () => !this.signal?.aborted,
      stopping: () => this.signal?.aborted === true,
      notifyOutcome: options?.notifyOutcome,
      checkAvailability: (intent) => this.checkAvailability(intent),
      verifyIdentity: (intent) => this.verifyIdentity(intent),
      executeResume: (intent) => this.executeResume(intent),
    };
  }

  async checkAvailability(intent: ResumeIntent): Promise<ResumeAvailabilityCheck> {
    if (intent.targetKind !== 'cli-job' && intent.targetKind !== 'vscode-claude') {
      return { available: false, reason: `Unsupported targetKind for Claude adapter: ${intent.targetKind}` };
    }
    const meta = this.resolveTarget(intent);
    if (meta.uiOnly) {
      return { available: false, reason: VSCODE_CLAUDE_INFEASIBILITY_NOTE };
    }
    const sessionId = meta.sessionId ?? intent.targetId;
    if (!SAFE_SESSION_ID.test(sessionId)) {
      return { available: false, reason: `Invalid Claude session ID: ${sessionId}` };
    }
    const version = await this.runner(this.claudeBin, ['--version'], { timeoutMs: 10_000 });
    if (version.exitCode !== 0) {
      return {
        available: false,
        reason: `Claude CLI unavailable (${version.broken?.reason ?? `exit ${version.exitCode}`})`,
      };
    }
    return { available: true };
  }

  async verifyIdentity(intent: ResumeIntent): Promise<ResumeJobIdentity | null> {
    const meta = this.resolveTarget(intent);
    if (meta.uiOnly) return null;
    const sessionId = meta.sessionId ?? intent.targetId;
    if (!SAFE_SESSION_ID.test(sessionId)) return null;

    if (meta.sessionFile) {
      const content = this.readSessionFile(meta.sessionFile);
      if (content === null) return null;
      const fingerprint = computeClaudeSessionFingerprint(sessionId, content, meta.cwd ?? '');
      return {
        targetId: sessionId,
        targetFingerprint: fingerprint,
        stillActive: true,
      };
    }

    return {
      targetId: sessionId,
      targetFingerprint: intent.targetFingerprint,
      stillActive: true,
    };
  }

  async executeResume(intent: ResumeIntent): Promise<ResumeAttemptOutcome> {
    if (
      intent.permissionScope.allowedAction !== 'resume-named-job' ||
      intent.permissionScope.targetId !== intent.targetId ||
      intent.permissionScope.allowSecurityPrompts ||
      intent.permissionScope.allowLimitBypass ||
      !intent.permissionScope.modelOverrideBlocked
    ) {
      return { kind: 'failed', reason: 'Resume permission scope violated.', retryable: false };
    }

    const meta = this.resolveTarget(intent);
    if (meta.uiOnly) {
      return { kind: 'failed', reason: VSCODE_CLAUDE_INFEASIBILITY_NOTE, retryable: false };
    }

    // Without a folder of its own the program starts in the current one.
    if (inJobWorktree(meta.cwd ?? process.cwd()))
      return { kind: 'failed', reason: JOB_WORKTREE_REFUSED, retryable: false };

    const sessionId = meta.sessionId ?? intent.targetId;
    const prompt = meta.resumePrompt ?? this.defaultPrompt;
    const result = await this.runner(this.claudeBin, ['--resume', sessionId, '-p', prompt, '--output-format', 'json'], {
      cwd: meta.cwd,
      timeoutMs: this.timeoutMs,
      onProcesses: noteIn(this.runs, intent.id),
    });

    // Before its words: a run that was cut off may have written them about its own work, and never runs again.
    if (result.broken) {
      const { reason, ran } = result.broken;
      if (!ran && this.signal?.aborted) return { kind: 'not-started' };
      return { kind: 'failed', reason: `claude --resume: ${reason}`, retryable: false, detail: { ran } };
    }
    // B-608-T03: the program's own result says whether it failed; what a finished session wrote says nothing of a limit.
    const said = claudeResult(result.stdout);
    if (result.exitCode !== 0 || said?.ok === false) {
      // The text of a failed result is Claude's own message, that of a success its answer, which says nothing here;
      // without a result, all it printed is read, more broadly.
      const words = said?.ok ? '' : `${said ? said.text : result.stdout}\n${result.stderr}`;
      const limit = saysLimit(words) || LIMIT.test(words) || (!said && /quota|try again/i.test(words));
      if (limit && result.exitCode !== 0)
        return { kind: 'deferred', reason: 'Provider token/rate limit still active at deadline.' };
      if (/already running|session.*locked|in use/i.test(words))
        return { kind: 'failed', reason: 'Target Claude session is already running.', retryable: false };
      return {
        kind: 'failed',
        reason: `claude --resume ${result.exitCode ? `ended with exit code ${result.exitCode}` : 'reported an error'}`,
        retryable: false,
        detail: { ran: true },
      };
    }

    return {
      kind: 'resumed',
      detail: {
        adapter: 'claude-cli',
        sessionId,
        exitCode: result.exitCode,
      },
    };
  }
}
