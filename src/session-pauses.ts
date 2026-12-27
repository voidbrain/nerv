import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './sqlite-transaction.ts';
import { WAKE_AFTER_RESET_MS } from './session-pause.ts';
import { SESSION_WINDOWS, type SessionLimit } from './window-hold.ts';

/** Awake minutes after the reset in which nobody took the pause, before the owner is told. */
export const NOT_TAKEN_MS = 15 * 60_000;
/** Looks come every minute; a look this much later than the last means NERV or the Mac was not running: the count starts again. */
export const LOOK_GAP_MS = 150_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_pauses (
  session_id TEXT PRIMARY KEY,
  repo_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  note_path TEXT,
  reset_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  taken_by TEXT,
  paused_at INTEGER NOT NULL DEFAULT 0,
  taken_at INTEGER,
  awake_ms INTEGER NOT NULL DEFAULT 0,
  last_look INTEGER,
  told INTEGER NOT NULL DEFAULT 0
);
`;

export type SessionPauseStatus = 'waiting' | 'weekly' | 'taken' | 'cancelled';

export interface SessionPause {
  sessionId: string;
  repoPath: string;
  branch: string;
  notePath: string | null;
  resetAt: number;
  /** When the window wakes the session: null for a weekly pause, which waits for the owner. */
  wakeAt: number | null;
  status: SessionPauseStatus;
  takenBy: string | null;
  pausedAt: number;
  takenAt: number | null;
}

export interface SessionPauseInput {
  sessionId: string;
  repoPath: string;
  branch: string;
  resetAt: number;
  notePath?: string;
}

export type TakeResult =
  | { kind: 'taken' }
  /** The session that took it asks again: nothing more to do, and no conflict. */
  | { kind: 'yours' }
  | { kind: 'conflict'; by: string }
  /** A weekly pause waits for the owner's answer. */
  | { kind: 'weekly' }
  | { kind: 'none' };

interface Row {
  session_id: string;
  repo_path: string;
  branch: string;
  note_path: string | null;
  reset_at: number;
  status: SessionPauseStatus;
  taken_by: string | null;
  paused_at: number;
  taken_at: number | null;
  awake_ms: number;
  last_look: number | null;
  told: number;
}

/**
 * F-272-T04: the pauses of coding sessions, each taken once. NERV starts nothing: the paused session wakes itself in its
 * own window and takes its pause here; when nobody has taken it, one message tells the owner.
 */
export class SessionPauses {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
  }

  private row(sessionId: string): Row | undefined {
    return this.db.prepare('SELECT * FROM session_pauses WHERE session_id=?').get(sessionId) as unknown as
      Row | undefined;
  }

  private static view(r: Row): SessionPause {
    return {
      sessionId: r.session_id,
      repoPath: r.repo_path,
      branch: r.branch,
      notePath: r.note_path,
      resetAt: r.reset_at,
      wakeAt: r.status === 'weekly' ? null : r.reset_at + WAKE_AFTER_RESET_MS,
      status: r.status,
      takenBy: r.taken_by,
      pausedAt: r.paused_at,
      takenAt: r.taken_at,
    };
  }

  list(): SessionPause[] {
    const rows = this.db
      .prepare('SELECT * FROM session_pauses ORDER BY reset_at, session_id')
      .all() as unknown as Row[];
    return rows.map((r) => SessionPauses.view(r));
  }

  /**
   * Records a pause; a session already waiting with the same reset is the same pause. So is a weekly one, with its new
   * note: it stays weekly until the owner has answered.
   */
  pause(input: SessionPauseInput, now = Date.now()): { pause: SessionPause; existing?: true } {
    return transaction(this.db, () => {
      const was = this.row(input.sessionId);
      if (was && was.status === 'waiting' && was.reset_at === input.resetAt)
        return { pause: SessionPauses.view(was), existing: true };
      this.db
        .prepare(
          `INSERT INTO session_pauses(session_id,repo_path,branch,note_path,reset_at,status,paused_at) VALUES(?,?,?,?,?,'waiting',?)
           ON CONFLICT(session_id) DO UPDATE SET repo_path=excluded.repo_path, branch=excluded.branch,
             note_path=excluded.note_path, reset_at=excluded.reset_at,
             status=CASE status WHEN 'weekly' THEN 'weekly' ELSE 'waiting' END, taken_by=NULL, taken_at=NULL,
             paused_at=excluded.paused_at, awake_ms=0, last_look=NULL, told=0`,
        )
        .run(input.sessionId, input.repoPath, input.branch, input.notePath ?? null, input.resetAt, now);
      const pause = SessionPauses.view(this.row(input.sessionId)!);
      return { pause, ...(was?.status === 'weekly' ? { existing: true as const } : {}) };
    });
  }

  /** Takes the pause, once: of two askers, in one transaction, one gets it and the other is told who has it. */
  take(sessionId: string, taker: string, now: number, options: { ownerAnswered?: boolean } = {}): TakeResult {
    return transaction(this.db, (): TakeResult => {
      const r = this.row(sessionId);
      if (!r || r.status === 'cancelled') return { kind: 'none' };
      if (r.status === 'taken')
        return r.taken_by === taker ? { kind: 'yours' } : { kind: 'conflict', by: r.taken_by ?? '' };
      if (r.status === 'weekly' && !options.ownerAnswered) return { kind: 'weekly' };
      this.db
        .prepare("UPDATE session_pauses SET status='taken', taken_by=?, taken_at=? WHERE session_id=?")
        .run(taker, now, sessionId);
      return { kind: 'taken' };
    });
  }

  /** Still over the five hours on waking: the pause moves to the new reset, counted from nothing; also one the owner answered. */
  moveTo(sessionId: string, resetAt: number): boolean {
    const run = this.db
      .prepare(
        "UPDATE session_pauses SET reset_at=?, status='waiting', awake_ms=0, last_look=NULL, told=0 WHERE session_id=? AND status IN ('waiting','weekly')",
      )
      .run(resetAt, sessionId);
    return run.changes > 0;
  }

  /** The week is at its stop: no wake-up; it waits for the owner's answer. */
  makeWeekly(sessionId: string): boolean {
    const run = this.db
      .prepare("UPDATE session_pauses SET status='weekly' WHERE session_id=? AND status IN ('waiting','weekly')")
      .run(sessionId);
    return run.changes > 0;
  }

  /** The owner cancels a pause that nobody has taken. */
  cancel(sessionId: string): boolean {
    const run = this.db
      .prepare("UPDATE session_pauses SET status='cancelled' WHERE session_id=? AND status IN ('waiting','weekly')")
      .run(sessionId);
    return run.changes > 0;
  }

  /**
   * One look, every minute while NERV runs. Awake minutes after the reset are counted; a look long after the last one
   * (a sleep, a stopped NERV) starts the count again. At 15 minutes with the pause not taken, one message, written and
   * marked in one transaction, so a second look or a restart never repeats it. An inbox that fails keeps the count, and
   * the next look tries again.
   */
  look(now: number, notify: (message: string) => string): void {
    const rows = this.db.prepare("SELECT session_id FROM session_pauses WHERE status='waiting'").all();
    for (const { session_id } of rows as unknown as Pick<Row, 'session_id'>[]) {
      const awake = this.count(session_id, now);
      if (awake < NOT_TAKEN_MS) continue;
      try {
        transaction(this.db, () => {
          const r = this.row(session_id);
          if (!r || r.status !== 'waiting' || r.told || now < r.reset_at) return;
          this.db.prepare('UPDATE session_pauses SET told=1 WHERE session_id=?').run(session_id);
          notify(notTakenMessage(SessionPauses.view(r)));
        });
      } catch (e) {
        console.error(`The message of a paused session was not written: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** Counts this look of a waiting pause and gives its awake time after the reset. */
  private count(sessionId: string, now: number): number {
    return transaction(this.db, () => {
      const r = this.row(sessionId);
      if (!r || r.status !== 'waiting' || now < r.reset_at) return 0;
      const awake =
        r.last_look !== null && now - r.last_look <= LOOK_GAP_MS
          ? r.awake_ms + (now - Math.max(r.last_look, r.reset_at))
          : 0;
      this.db
        .prepare('UPDATE session_pauses SET awake_ms=?, last_look=? WHERE session_id=?')
        .run(awake, now, sessionId);
      return awake;
    });
  }
}

/** The one message when nobody took the pause: which session, where, what to do. */
export function notTakenMessage(p: SessionPause): string {
  return (
    `Needs attention: the paused coding session ${p.sessionId} on ${p.branch} in ${p.repoPath} did not go on 15 minutes after its reset. ` +
    `Its window may be closed, busy or waiting. Close the old window first, then open a new session from its note${p.notePath ? ` (${p.notePath})` : ''}. ` +
    `Or cancel the pause: nerv session-limit cancel ${p.sessionId}.`
  );
}

/** `nerv session-limit list`: the resumes and the pauses, each pause with its time of return. */
export function listText(resumes: readonly unknown[], pauses: SessionPauses): string {
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  const shown = pauses.list().map((p) => ({ ...p, resetAt: iso(p.resetAt), wakeAt: iso(p.wakeAt) }));
  return JSON.stringify({ resumes, pauses: shown }, null, 2);
}

/**
 * `nerv session-limit cancel SESSION` and `wake SESSION TAKER [--owner-answered]`. Exit code 1 with no such pause, or when
 * the session may not go on.
 */
export function sessionPauseCommand(pauses: SessionPauses, limits: readonly SessionLimit[], args: string[]): string {
  const [sub, sessionId, taker] = args;
  if (sub === 'cancel') {
    if (pauses.cancel(sessionId!)) return `Cancelled the pause of ${sessionId}.`;
    process.exitCode = 1;
    return 'No such pause waiting.';
  }
  const out = wakeSession(pauses, limits, sessionId!, taker!, Date.now(), {
    ownerAnswered: args.includes('--owner-answered'),
  });
  if (out.kind !== 'taken' && out.kind !== 'yours') process.exitCode = 1;
  const unread = SESSION_WINDOWS.filter(({ window }) =>
    limits.some((l) => l.provider === 'claude' && l.window === window && l.say === 'unknown'),
  ).map((w) => `the ${w.label}`);
  const note =
    out.kind === 'taken' && unread.length ? `There is no reading of ${unread.join(' and ')}: say so once.` : '';
  return JSON.stringify({ ...out, ...(note ? { note } : {}) });
}

export type WakeResult = TakeResult | { kind: 'moved'; wakeAt: number } | { kind: 'unreachable'; reason: string };

/**
 * What a paused session does on waking, or when the owner writes in its window: reads the limits first. The week at its
 * stop: the pause becomes a weekly one, unless the owner has answered. The five hours still over: it moves to the new
 * reset. Otherwise it takes the pause. When NERV does not answer, the session does not go on.
 */
export function wakeSession(
  pauses: SessionPauses,
  limits: readonly SessionLimit[],
  sessionId: string,
  taker: string,
  now: number,
  options: { ownerAnswered?: boolean } = {},
): WakeResult {
  try {
    const mine = pauses.list().find((p) => p.sessionId === sessionId);
    // The session that took it already has nothing more to do, whatever the limits say.
    if (mine?.status === 'taken' && mine.takenBy === taker) return { kind: 'yours' };
    const claude = limits.filter((l) => l.provider === 'claude');
    if (
      mine?.status === 'waiting' &&
      !options.ownerAnswered &&
      claude.some((l) => l.window === 'week' && l.say === 'stop')
    ) {
      pauses.makeWeekly(sessionId);
      return { kind: 'weekly' };
    }
    const five = claude.find((l) => l.window === 'five-hour');
    const resetsAt = five?.resetsAt ? Date.parse(five.resetsAt) : NaN;
    const mayGoOn = mine?.status === 'waiting' || options.ownerAnswered;
    if (mayGoOn && five?.say === 'stop' && Number.isFinite(resetsAt) && pauses.moveTo(sessionId, resetsAt))
      return { kind: 'moved', wakeAt: resetsAt + WAKE_AFTER_RESET_MS };
    return pauses.take(sessionId, taker, now, options);
  } catch (e) {
    return { kind: 'unreachable', reason: e instanceof Error ? e.message : String(e) };
  }
}
