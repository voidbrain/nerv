/**
 * F-185-T04 (docs/design/F-185-T04.md, "Data shape"): the owner's consent to run a queue's batch and the coding jobs
 * started under it, in NERV's SQLite beside the batches (operational state). One grant per queue and batch: its key is
 * the no-duplicate-card rule. Plain TypeScript; the tables are created when missing, so no migration.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { RunFailureCause } from './queue-health.ts';
import type { Runner } from './queue-runs.ts';

export const GRANT_STATES = ['proposed', 'approved', 'refused', 'interrupted', 'ended'] as const;
export type GrantState = (typeof GRANT_STATES)[number];
export type QueueJobState = 'running' | 'ended' | 'failed' | 'interrupted';
/**
 * F-221-T01: why a job ended failed, as the job's own end says it (never read from an agent's summary): a run
 * failure, a stop by the owner, or a usage limit whose session resumes itself (F-090-T04).
 */
export type JobEndCause = RunFailureCause | 'cancelled' | 'session-resume';
export interface JobEnd {
  cause?: JobEndCause;
  /** When the usage limit resets (ISO time). */
  resetAt?: string;
}

/** A step as its start card lists it: the repository, the runner and model it starts with, the owner's note. */
export interface CardStep {
  step: string;
  repo: string;
  runner: Runner;
  model: string;
  note?: string;
}

export interface QueueGrant {
  queue: number;
  batch: number;
  frozen: string;
  approval: string | null;
  state: GrantState;
  steps: CardStep[];
  /** 1, then one more at each re-proposal: steps are tried once per round. */
  round: number;
  reason: string | null;
  created: string;
  decided: string | null;
}

export interface QueueJob {
  queue: number;
  batch: number;
  step: string;
  jobId: string;
  runner: string;
  model: string;
  state: QueueJobState;
  round: number;
  reason: string | null;
  started: string;
  ended: string | null;
  cause: JobEndCause | null;
  resetAt: string | null;
  /** F-221-T01: when the owner was told the queue is Stuck on this job (once, across restarts). */
  notified: string | null;
  /** F-164-T93: when the queue's Stop reached this job; ended cancelled, its step goes back to Ready for Resume. */
  stopped: string | null;
}

const SCHEMA =
  'CREATE TABLE IF NOT EXISTS queue_grants(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, ' +
  "approval TEXT, state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','interrupted','ended')), " +
  'steps TEXT NOT NULL, round INTEGER NOT NULL, reason TEXT, created TEXT NOT NULL, decided TEXT, ' +
  'PRIMARY KEY(queue, batch));' +
  'CREATE TABLE IF NOT EXISTS queue_jobs(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, ' +
  'job_id TEXT PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, ' +
  "state TEXT NOT NULL CHECK(state IN ('running','ended','failed','interrupted')), round INTEGER NOT NULL, " +
  'reason TEXT, started TEXT NOT NULL, ended TEXT);' +
  // One job per queue at a time.
  "CREATE UNIQUE INDEX IF NOT EXISTS queue_jobs_running ON queue_jobs(queue) WHERE state = 'running'";

interface GrantRow extends Omit<QueueGrant, 'steps'> {
  steps: string;
}
const toGrant = (r: GrantRow): QueueGrant => ({ ...r, steps: JSON.parse(r.steps) as CardStep[] });
const JOB_COLUMNS =
  'queue, batch, step, job_id AS jobId, runner, model, state, round, reason, started, ended, cause, ' +
  'reset_at AS resetAt, notified, stopped FROM queue_jobs';
/** F-221-T01, additive: a job's end cause, a limit's reset and the Stuck message's mark; F-164-T93: a queue Stop. */
const JOB_END_COLUMNS = ['cause', 'reset_at', 'notified', 'stopped'];

export class QueueGrants {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
    const have = new Set((db.prepare('PRAGMA table_info(queue_jobs)').all() as { name: string }[]).map((c) => c.name));
    for (const c of JOB_END_COLUMNS) if (!have.has(c)) db.exec(`ALTER TABLE queue_jobs ADD COLUMN ${c} TEXT`);
  }

  get(queue: number, batch: number): QueueGrant | null {
    const r = this.db.prepare('SELECT * FROM queue_grants WHERE queue = ? AND batch = ?').get(queue, batch) as
      GrantRow | undefined;
    return r ? toGrant({ ...r }) : null;
  }

  /**
   * Claims the card for a batch before it is made: a new `proposed` grant, or a refused or interrupted one proposed
   * again (a new round, the old approval forgotten). Null when another tick holds it: only one card is ever made.
   */
  propose(queue: number, batch: number, frozen: string, steps: CardStep[], now = new Date()): QueueGrant | null {
    const at = now.toISOString();
    const changed =
      this.db
        .prepare(
          "INSERT INTO queue_grants(queue, batch, frozen, approval, state, steps, round, reason, created) VALUES(?, ?, ?, NULL, 'proposed', ?, 1, NULL, ?) " +
            "ON CONFLICT(queue, batch) DO UPDATE SET state = 'proposed', approval = NULL, frozen = excluded.frozen, " +
            'steps = excluded.steps, round = round + 1, reason = NULL, created = excluded.created, decided = NULL ' +
            "WHERE state IN ('refused', 'interrupted')",
        )
        .run(queue, batch, frozen, JSON.stringify(steps), at).changes > 0;
    return changed ? this.get(queue, batch) : null;
  }

  /** The card made for a proposed grant of this round. */
  setApproval(queue: number, batch: number, round: number, approval: string): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET approval = ? WHERE queue = ? AND batch = ? AND round = ? AND state = 'proposed'",
      )
      .run(approval, queue, batch, round);
  }

  /** A proposed grant is refused (the card denied, expired or never made), with the reason. */
  refuse(queue: number, batch: number, reason: string, now = new Date()): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'refused', reason = ?, decided = ? WHERE queue = ? AND batch = ? AND state = 'proposed'",
      )
      .run(reason.slice(0, 500), now.toISOString(), queue, batch);
  }

  /** The owner approved the card: only the proposed grant waiting for that very card. */
  approve(queue: number, batch: number, approval: string, now = new Date()): boolean {
    return (
      this.db
        .prepare(
          "UPDATE queue_grants SET state = 'approved', decided = ? WHERE queue = ? AND batch = ? AND state = 'proposed' AND approval = ?",
        )
        .run(now.toISOString(), queue, batch, approval).changes > 0
    );
  }

  /** The batch has no open step left: its grant ends. */
  end(queue: number, batch: number, reason: string): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'ended', reason = ? WHERE queue = ? AND batch = ? AND state = 'approved'",
      )
      .run(reason.slice(0, 500), queue, batch);
  }

  /** The jobs of a batch, oldest first; of one round when given. */
  jobs(queue: number, batch: number, round?: number): QueueJob[] {
    const rows =
      round === undefined
        ? this.db.prepare(`SELECT ${JOB_COLUMNS} WHERE queue = ? AND batch = ? ORDER BY started`).all(queue, batch)
        : this.db
            .prepare(`SELECT ${JOB_COLUMNS} WHERE queue = ? AND batch = ? AND round = ? ORDER BY started`)
            .all(queue, batch, round);
    return (rows as unknown as QueueJob[]).map((r) => ({ ...r }));
  }

  /** The queue's running job, if any. */
  running(queue: number): QueueJob | undefined {
    const r = this.db.prepare(`SELECT ${JOB_COLUMNS} WHERE queue = ? AND state = 'running'`).get(queue) as
      QueueJob | undefined;
    return r && { ...r };
  }

  /**
   * Writes a running job before its agent starts, under a claim id the start then replaces with the job's own id; the
   * unique index refuses a second running job of the queue.
   */
  claimJob(
    job: { queue: number; batch: number; step: string; runner: string; model: string; round: number },
    now = new Date(),
  ): string {
    const claim = `claim-${randomUUID()}`;
    this.db
      .prepare(
        "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, reason, started) VALUES(?, ?, ?, ?, ?, ?, 'running', ?, NULL, ?)",
      )
      .run(job.queue, job.batch, job.step, claim, job.runner, job.model, job.round, now.toISOString());
    return claim;
  }

  setJobId(claim: string, jobId: string): void {
    this.db.prepare('UPDATE queue_jobs SET job_id = ? WHERE job_id = ?').run(jobId, claim);
  }

  /** A running job ends (the nervous process's job-end callback, or a start that threw). */
  endJob(jobId: string, state: 'ended' | 'failed', reason: string | null, now = new Date(), end: JobEnd = {}): void {
    this.db
      .prepare(
        "UPDATE queue_jobs SET state = ?, reason = ?, ended = ?, cause = ?, reset_at = ? WHERE job_id = ? AND state = 'running'",
      )
      .run(state, reason?.slice(0, 500) ?? null, now.toISOString(), end.cause ?? null, end.resetAt ?? null, jobId);
  }

  /** F-221-T01: a usage limit's reset read later (from the allowance snapshots), kept so a restart still waits for it. */
  setReset(jobId: string, resetAt: string): void {
    this.db.prepare('UPDATE queue_jobs SET reset_at = ? WHERE job_id = ? AND reset_at IS NULL').run(resetAt, jobId);
  }

  /** F-221-T01: marks the Stuck message as sent; false when it already was (one message, across restarts). */
  markNotified(jobId: string, now = new Date()): boolean {
    return (
      this.db
        .prepare('UPDATE queue_jobs SET notified = ? WHERE job_id = ? AND notified IS NULL')
        .run(now.toISOString(), jobId).changes > 0
    );
  }

  /** F-164-T93: the queue's Stop is stopping this running job; its step is started again on Resume. */
  markStopped(jobId: string, now = new Date()): void {
    this.db
      .prepare("UPDATE queue_jobs SET stopped = ? WHERE job_id = ? AND state = 'running'")
      .run(now.toISOString(), jobId);
  }

  /** F-221-T01: a Stuck queue's approved grant is refused with why; saving the queue count asks for a new card. */
  stuck(queue: number, batch: number, reason: string, now = new Date()): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'refused', reason = ?, decided = ? WHERE queue = ? AND batch = ? AND state = 'approved'",
      )
      .run(reason.slice(0, 500), now.toISOString(), queue, batch);
  }

  /**
   * At nervous start: no job outlives the process that ran it, so a running job is interrupted, and so is every
   * approved grant; an interrupted grant is proposed again as a new card, never resumed on its own.
   */
  recover(now = new Date()): void {
    const at = now.toISOString();
    this.db
      .prepare(
        "UPDATE queue_jobs SET state = 'interrupted', reason = 'the service stopped while it ran', ended = ? WHERE state = 'running'",
      )
      .run(at);
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'interrupted', reason = 'the service restarted', decided = ? WHERE state = 'approved'",
      )
      .run(at);
  }
}
