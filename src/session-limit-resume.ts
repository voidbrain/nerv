import type { NoticeLevel } from './notice-levels.ts';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeHeadlessResumeFingerprint,
  createHeadlessResumeDeps,
  type HeadlessResumeOptions,
  type HeadlessResumeTarget,
  inJobWorktree,
  JOB_WORKTREE_REFUSED,
  saysOnlyLimit,
} from './headless-resume.ts';
import {
  runResumeEngineTick,
  type ResumeEngineTickResult,
  type ResumeIntent,
  type ResumeIntentStore,
} from './resume-intent.ts';
import { endLeftOver, isRunning, listProcesses, SLOW_PS_MS } from './process-tree.ts';
import { transaction } from './sqlite-transaction.ts';
import { SessionPauses } from './session-pauses.ts';

/**
 * F-090-T04: coding sessions that stopped at their usage limit, recorded with their reset time, so `serve` resumes each
 * once after the reset through the headless adapter (F-090-T02). The target row is durable next to its resume intent,
 * so a restart between recording and the reset loses nothing; the intent allows one attempt, so nothing runs twice.
 * Base-local: the repository path belongs to this host, so the table is not replicated.
 */
const SESSION_LIMIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS session_limit_targets (
  intent_id TEXT PRIMARY KEY REFERENCES resume_intents(id),
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  prompt TEXT,
  notice_id TEXT,
  job_id TEXT,
  sortie_id TEXT,
  by_queue INTEGER NOT NULL DEFAULT 0,
  head TEXT,
  files TEXT,
  spent_usd REAL,
  run_id TEXT,
  told TEXT,
  goes_on_from TEXT
);
`;

/** B-614, additive: what a coding job needs to go on; a row without a job is a session the owner recorded. */
const JOB_COLUMNS = {
  job_id: 'TEXT',
  sortie_id: 'TEXT',
  by_queue: 'INTEGER NOT NULL DEFAULT 0',
  head: 'TEXT',
  files: 'TEXT',
  spent_usd: 'REAL',
  run_id: 'TEXT',
  told: 'TEXT',
  goes_on_from: 'TEXT',
};
export function openSessionLimits(db: DatabaseSync): void {
  db.exec(SESSION_LIMIT_SCHEMA);
  const have = new Set(
    (db.prepare('PRAGMA table_info(session_limit_targets)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of Object.entries(JOB_COLUMNS))
    if (!have.has(name)) db.exec(`ALTER TABLE session_limit_targets ADD COLUMN ${name} ${type}`);
}

/** B-614: a coding job stopped at its usage limit, as NERV itself read it when the run ended. */
export interface LimitedJob {
  jobId: string;
  /** The run that was limited. */
  runId: string;
  /** B-614-T02: the runs before it that it went on from without anyone asking: a Stop of one of them is for it too. */
  goesOnFrom?: readonly string[];
  /** What that run was told (`promptHash`): a newer approval that says something else starts a new session. */
  told: string;
  /** The sortie of the approval it was started on. */
  sortieId: string;
  /** A queue's job goes on only when its queue starts the step again (`startQueueStep`), under all that holds a queue. */
  byQueue: boolean;
  /** The commit and files it left (`jobWorkState`): it goes on only from there. */
  head: string;
  files: string;
  /** What it has used of its spending limit. */
  spentUsd: number;
}

export interface SessionLimitInput {
  agent?: string;
  sessionId: string;
  repoPath: string;
  branch: string;
  /** Epoch milliseconds when the agent's usage limit resets. */
  resetAt: number;
  prompt?: string;
  job?: LimitedJob;
  /** How long after the reset the resume may still start; default one day. */
  windowMs?: number;
}

export interface SessionLimitRecord {
  intent: ResumeIntent;
  target: HeadlessResumeTarget;
  job?: LimitedJob;
  existing?: true;
}

interface TargetRow {
  intent_id: string;
  agent: string;
  session_id: string;
  repo_path: string;
  branch: string;
  prompt: string | null;
  job_id: string | null;
  sortie_id: string | null;
  by_queue: number;
  head: string | null;
  files: string | null;
  spent_usd: number | null;
  run_id: string | null;
  told: string | null;
  goes_on_from: string | null;
}

/** B-614: a prompt, to compare with another; its text stays out of the table. */
export const promptHash = (prompt: string): string => createHash('sha256').update(prompt.trim()).digest('hex');

const runIds = (kept: string | null): string[] => (kept ? (JSON.parse(kept) as string[]) : []);

const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_MS = 7 * DEFAULT_WINDOW_MS;
/** How long what a killed NERV left running has to end by itself. */
const LEFT_GRACE_MS = 1000;
/** Longer than a start takes: a claim this old is of a NERV that is gone. */
const JOB_LEASE_MS = 60_000;
/** Inbox notices say this when the owner has to look: the run did not happen or did not finish. */
export const NEEDS_ATTENTION = 'Needs attention';

export class SessionLimitResumes {
  private readonly db: DatabaseSync;
  private readonly intents: ResumeIntentStore;
  /** F-272-T04: the pauses of sessions that wake themselves; NERV resumes none of them. */
  readonly pauses: SessionPauses;
  constructor(db: DatabaseSync, intents: ResumeIntentStore) {
    this.db = db;
    this.intents = intents;
    this.pauses = new SessionPauses(db);
  }

  /** Records a session stopped at its limit. Recording it again while its resume is still waiting returns the same one. */
  record(input: SessionLimitInput, now = Date.now()): SessionLimitRecord {
    const agent = input.agent ?? 'claude';
    if (agent !== 'claude') throw new Error(`Unsupported coding agent "${agent}"; only claude resumes headless.`);
    if (typeof input.sessionId !== 'string' || !SAFE_SESSION_ID.test(input.sessionId))
      throw new Error('Invalid session ID.');
    if (typeof input.repoPath !== 'string' || !isAbsolute(input.repoPath))
      throw new Error('The repository path must be absolute.');
    if (typeof input.branch !== 'string' || !input.branch.trim() || input.branch.length > 255)
      throw new Error('A branch name is required.');
    if (!input.job && inJobWorktree(input.repoPath)) throw new Error(`Not recorded: ${JOB_WORKTREE_REFUSED}.`);
    if (!Number.isFinite(input.resetAt)) throw new Error('The reset time must be a valid time.');
    const windowMs = input.windowMs ?? DEFAULT_WINDOW_MS;
    if (!Number.isInteger(windowMs) || windowMs <= 0 || windowMs > MAX_WINDOW_MS)
      throw new Error('The resume window is between one millisecond and seven days.');
    const prompt = input.prompt?.trim() || undefined;
    if (prompt && prompt.length > 2000) throw new Error('The continuation prompt is at most 2000 characters.');
    const target: HeadlessResumeTarget = {
      agent,
      sessionId: input.sessionId,
      repoPath: input.repoPath,
      branch: input.branch.trim(),
      ...(prompt ? { prompt } : {}),
    };
    const { job } = input;
    const fingerprint = `${computeHeadlessResumeFingerprint(target)}${job ? `:${job.head}:${job.files}` : ''}`;
    const waiting = this.list().find(
      (r) =>
        (r.intent.status === 'pending' || r.intent.status === 'leased') && r.intent.targetFingerprint === fingerprint,
    );
    if (waiting) return { ...waiting, existing: true };
    const intent = this.intents.create({
      targetKind: job ? 'coding-job' : 'cli-job',
      targetId: target.sessionId,
      targetFingerprint: fingerprint,
      permissionScope: {
        allowedAction: 'resume-named-job',
        targetId: target.sessionId,
        allowSecurityPrompts: false,
        allowLimitBypass: false,
        modelOverrideBlocked: true,
        grantedBy: 'owner',
      },
      resetAt: input.resetAt,
      expiresAt: input.resetAt + windowMs,
      maxAttempts: 1,
      now,
    });
    this.db
      .prepare(
        'INSERT INTO session_limit_targets(intent_id,agent,session_id,repo_path,branch,prompt,job_id,sortie_id,by_queue,head,files,spent_usd,run_id,told,goes_on_from) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        intent.id,
        agent,
        target.sessionId,
        target.repoPath,
        target.branch,
        prompt ?? null,
        job?.jobId ?? null,
        job?.sortieId ?? null,
        job?.byQueue ? 1 : 0,
        job?.head ?? null,
        job?.files ?? null,
        job?.spentUsd ?? null,
        job?.runId ?? null,
        job?.told ?? null,
        job?.goesOnFrom ? JSON.stringify(job.goesOnFrom) : null,
      );
    return { intent, target, ...(job ? { job } : {}) };
  }

  private rows(): TargetRow[] {
    return this.db.prepare('SELECT * FROM session_limit_targets').all() as unknown as TargetRow[];
  }

  /**
   * B-614: starts a limited job's next run through `launch`, once: its one attempt is claimed first, so of two that ask
   * at the same time, or a NERV started again, one gets it. A `launch` that throws `isWait` (the repository is held, NERV
   * is about to update) gives the attempt back. Null when no job of this ID waits, or not yet.
   */
  startJob<T>(
    jobId: string,
    launch: (job: LimitedJob, target: HeadlessResumeTarget) => T,
    isWait: (e: unknown) => boolean,
    now = Date.now(),
  ): T | null {
    const waiting = this.list().find((r) => r.job?.jobId === jobId && r.intent.status === 'pending');
    if (!waiting?.job) return null;
    const { id } = waiting.intent;
    if (!this.intents.claimLease(id, `job:${process.pid}`, JOB_LEASE_MS, now)) return null;
    let run: T;
    try {
      run = launch(waiting.job, waiting.target);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      this.intents.recordAttemptOutcome(
        id,
        isWait(e) ? { kind: 'not-started' } : { kind: 'failed', reason, retryable: false },
        now,
      );
      throw e;
    }
    this.intents.recordAttemptOutcome(id, { kind: 'resumed', detail: { jobId } }, now);
    return run;
  }

  /**
   * B-614: a job that has been run again by other means, or that the owner stopped, does not go on by itself. False when
   * it did not wait (any more): another NERV may just have started it.
   */
  dropJob(jobId: string, why: string): boolean {
    return transaction(this.db, () => {
      const waiting = this.list().filter((r) => r.job?.jobId === jobId && r.intent.status === 'pending');
      for (const { intent } of waiting) this.intents.cancel(intent.id, why);
      return waiting.length > 0;
    });
  }

  /** B-614: the job that waits to go on after the limit of this run, or of any run of this job. */
  waiting(id: string): { jobId: string; runId: string; goesOnFrom: string[]; resetAt: string } | undefined {
    const r = this.db
      .prepare(
        "SELECT t.job_id AS jobId, t.run_id AS runId, t.goes_on_from AS earlier, i.reset_at AS resetAt FROM session_limit_targets t JOIN resume_intents i ON i.id = t.intent_id WHERE i.status = 'pending' AND t.job_id IS NOT NULL AND ? IN (t.job_id, t.run_id) LIMIT 1",
      )
      .get(id) as { jobId: string; runId: string; earlier: string | null; resetAt: number } | undefined;
    return (
      r && { jobId: r.jobId, runId: r.runId, goesOnFrom: runIds(r.earlier), resetAt: new Date(r.resetAt).toISOString() }
    );
  }

  /** B-614: what the job's newest limited run was told (`promptHash`), also when it waits no more. */
  told(jobId: string): string | undefined {
    const r = this.db
      .prepare('SELECT told FROM session_limit_targets WHERE job_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(jobId) as { told: string | null } | undefined;
    return r?.told ?? undefined;
  }

  targets(): Map<string, HeadlessResumeTarget> {
    const rows = this.rows();
    return new Map(
      rows.map((r) => [
        r.intent_id,
        {
          agent: r.agent,
          sessionId: r.session_id,
          repoPath: r.repo_path,
          branch: r.branch,
          ...(r.prompt ? { prompt: r.prompt } : {}),
        },
      ]),
    );
  }

  list(): SessionLimitRecord[] {
    const out: SessionLimitRecord[] = [];
    const targets = this.targets();
    for (const r of this.rows()) {
      const intent = this.intents.get(r.intent_id);
      const target = targets.get(r.intent_id)!;
      if (intent)
        out.push({
          intent,
          target,
          ...(r.job_id === null
            ? {}
            : {
                job: {
                  jobId: r.job_id,
                  runId: r.run_id ?? r.job_id,
                  goesOnFrom: runIds(r.goes_on_from),
                  told: r.told ?? '',
                  sortieId: r.sortie_id!,
                  byQueue: r.by_queue === 1,
                  head: r.head!,
                  files: r.files!,
                  spentUsd: r.spent_usd ?? 0,
                },
              }),
        });
    }
    return out;
  }

  /**
   * Tells the owner an intent's outcome once: the notice is written and marked in one transaction, so a second tick or a
   * restart never repeats it. Returns false when it was already told.
   */
  noticeOnce(intentId: string, write: () => string): boolean {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT notice_id FROM session_limit_targets WHERE intent_id=?').get(intentId) as
        { notice_id: string | null } | undefined;
      if (!row || row.notice_id !== null) return false;
      this.db.prepare('UPDATE session_limit_targets SET notice_id=? WHERE intent_id=?').run(write(), intentId);
      return true;
    });
  }
}

export interface SessionLimitTickOptions extends Pick<
  HeadlessResumeOptions,
  | 'execFn'
  | 'getBranch'
  | 'sessionExists'
  | 'timeoutMs'
  | 'stopGraceMs'
  | 'signal'
  | 'force'
  | 'lastLookMs'
  | 'holdUnseen'
  | 'psPath'
  | 'onStart'
> {
  owner: string;
  now?: number;
  /** B-614: the coding jobs of this NERV; without them a limited job waits. */
  jobs?: { resumeDue(jobId: string, now: number): void };
  /** Writes one owner-facing notice (the inbox during `serve`) and returns its ID. */
  notify: (message: string, level: NoticeLevel) => string;
}

const describe = (intent: ResumeIntent, target: HeadlessResumeTarget | undefined): string =>
  target ? `${target.sessionId} on ${target.branch} in ${target.repoPath}` : intent.targetId;

/** B-614: the notice for a job that did not go on; null when its own run, or its queue, tells how it went. */
function jobNotice(intent: ResumeIntent, job: LimitedJob): string | null {
  if (intent.status === 'resumed' || (job.byQueue && intent.status !== 'expired')) return null;
  const why = intent.status === 'expired' ? 'it could not start within a day of the reset' : intent.lastError;
  return `${NEEDS_ATTENTION}: coding job ${job.jobId} did not go on after its usage limit: ${why ?? 'unknown failure'}. Its work is on its branch and in its folder; ask for changes on its page to go on.`;
}

/** The owner-facing notice for a finished resume intent. */
export function sessionLimitNotice(intent: ResumeIntent, target: HeadlessResumeTarget | undefined): string {
  const what = describe(intent, target);
  if (intent.status === 'resumed') {
    const output = typeof intent.outcome?.output === 'string' ? intent.outcome.output : '';
    // F-090-T14: one resume only; a resumed run stopped at the limit again is the owner's, never another resume.
    if (saysOnlyLimit(output))
      return `${NEEDS_ATTENTION}: coding session ${what} hit its limit again after the resume; it was not resumed a second time.`;
    const tail = output.length > 1500 ? `…${output.slice(-1500)}` : output;
    return `Resumed coding session ${what} after its limit reset.${tail ? `\n\n${tail}` : ''}`;
  }
  if (intent.status === 'expired')
    return `${NEEDS_ATTENTION}: coding session ${what} was not resumed before its window closed (${intent.lastError ?? 'no run finished'}).`;
  // B-608: once it was started, work may be half done, so "not resumed" is only for what stopped it before.
  if (intent.outcome?.ran === true)
    return `${NEEDS_ATTENTION}: coding session ${what} was resumed and then ${intent.lastError}. Its work may be half done: look for uncommitted changes there. Nothing runs a second time.`;
  return `${NEEDS_ATTENTION}: coding session ${what} was not resumed: ${intent.lastError ?? 'unknown failure'}. Nothing ran a second time.`;
}

/**
 * B-608-T04: what a NERV that was killed left running of a resumed session is ended, each process known by its number
 * and its start time, never by the number alone; the lease is given back, so that the owner is told now. A run whose own
 * process still runs (`nerv headless-resume` in a terminal) is left alone.
 */
async function endLeftRuns(
  intents: ResumeIntentStore,
  options: SessionLimitTickOptions,
  now: number,
  targets: ReadonlyMap<string, HeadlessResumeTarget>,
): Promise<void> {
  const runs = intents.runs();
  const table = runs.length && process.platform !== 'win32' ? await listProcesses(options.psPath, SLOW_PS_MS) : null;
  // Without the process table nothing is known: the next pass looks again.
  if (!table) return;
  for (const { intentId, pid, processes, owner } of runs) {
    const [ownerPid, ownerStarted] = owner;
    const inHand =
      ownerStarted === null ? table.some((e) => e.pid === ownerPid) : isRunning(table, [ownerPid, ownerStarted]);
    if (inHand && ownerPid !== process.pid) continue;
    const ours = table.filter((e) => processes.some((p) => p[0] === e.pid && isRunning([e], p)));
    const ended =
      ours.length === 0 ||
      (await endLeftOver(
        pid,
        ours.map((e) => [e.pid, e.started] as const),
        LEFT_GRACE_MS,
        options.psPath,
      ));
    // The end, the telling and the note of the run at once: a NERV that dies in between does all of it again.
    intents.atOnce(() => {
      if (intents.get(intentId)?.status === 'leased') {
        const reason = ours.length
          ? 'worked on after NERV had been killed, and was ended when NERV started again'
          : 'NERV stopped while it ran, so it may or may not have finished';
        const intent = intents.recordAttemptOutcome(
          intentId,
          { kind: 'failed', reason, retryable: false, detail: { ran: true } },
          now,
        );
        // One of the session limits is told with the others, once; one resumed by hand here.
        if (!targets.has(intentId)) options.notify(sessionLimitNotice(intent, undefined), 'important');
      }
      if (ended) intents.clearRun(intentId);
    });
  }
}

/**
 * One pass of the live binding: resumes every recorded session whose reset time has passed, once, through the headless
 * adapter with its identity recheck (worktree, branch, session), then tells the owner each outcome exactly once,
 * including a resume a restart cut off (its single attempt is spent, so it expires instead of running again).
 */
export async function runSessionLimitTick(
  resumes: SessionLimitResumes,
  intents: ResumeIntentStore,
  options: SessionLimitTickOptions,
): Promise<ResumeEngineTickResult> {
  const now = options.now ?? Date.now();
  // F-272-T04: NERV starts nothing for a paused session; it looks, and tells the owner once when nobody took the pause.
  resumes.pauses.look(now, (message) => options.notify(message, 'important'));
  const targets = resumes.targets();
  await endLeftRuns(intents, options, now, targets);
  const timeoutMs = options.timeoutMs ?? 300_000;
  // A resume a restart cut off has spent its one attempt: it may or may not have run, so the owner decides, never a rerun.
  for (const { intent } of resumes.list())
    if (intent.status === 'leased' && intent.leaseExpiresAt !== null && intent.leaseExpiresAt <= now)
      intents.recordAttemptOutcome(
        intent.id,
        {
          kind: 'failed',
          reason: 'NERV stopped while it ran, so it may or may not have finished',
          retryable: false,
          detail: { ran: true },
        },
        now,
      );
  // B-614: a coding job goes on as a run of its own; one of a queue when its queue starts the step again.
  for (const { intent, job } of resumes.list())
    if (job && !job.byQueue && intent.status === 'pending' && intent.resetAt <= now && !options.signal?.aborted)
      options.jobs?.resumeDue(job.jobId, now);
  const result = await runResumeEngineTick(intents, {
    // The lease outlasts the run, so a slow resume is never taken for an abandoned one.
    leaseMs: timeoutMs + 60_000,
    ...createHeadlessResumeDeps(targets, {
      owner: options.owner,
      now,
      timeoutMs,
      ...(options.stopGraceMs !== undefined ? { stopGraceMs: options.stopGraceMs } : {}),
      runs: intents,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.force ? { force: options.force } : {}),
      ...(options.lastLookMs !== undefined ? { lastLookMs: options.lastLookMs } : {}),
      ...(options.holdUnseen ? { holdUnseen: true } : {}),
      ...(options.psPath ? { psPath: options.psPath } : {}),
      ...(options.onStart ? { onStart: options.onStart } : {}),
      ...(options.execFn ? { execFn: options.execFn } : {}),
      ...(options.getBranch ? { getBranch: options.getBranch } : {}),
      ...(options.sessionExists ? { sessionExists: options.sessionExists } : {}),
    }),
  });
  for (const { intent, target, job } of resumes.list()) {
    if (intent.status === 'pending' || intent.status === 'leased' || intent.status === 'cancelled') continue;
    const text = job ? jobNotice(intent, job) : sessionLimitNotice(intent, target);
    if (text === null) continue;
    const level = text.startsWith(NEEDS_ATTENTION) ? 'important' : 'info';
    resumes.noticeOnce(intent.id, () => options.notify(text, level));
  }
  return result;
}
