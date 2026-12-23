/**
 * F-185-T04 (docs/design/F-185-T04.md, "Data shape"): the owner's consent to run a queue's batch and the coding jobs
 * started under it, in NERV's SQLite beside the batches (operational state). One grant per queue and batch: its key is
 * the no-duplicate-card rule. Plain TypeScript; the tables are created when missing, so no migration.
 */
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { RunFailureCause } from './queue-health.ts';
import type { Runner } from './queue-runs.ts';
import type { CodexLimitHit } from './usage-allowance.ts';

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
  /** F-185-T34: the queue grant whose approval started this batch with no card; null for a batch's own card. */
  cover: string | null;
  state: GrantState;
  steps: CardStep[];
  /** 1, then one more at each re-proposal: steps are tried once per round. */
  round: number;
  /** F-221-T02: the other runner this round's card offered while a limit held the queue's own; null for its own card. */
  switchTo: Runner | null;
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
  /** F-185-T34: the queue grant it started under, if any. */
  grant: string | null;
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
  "CREATE UNIQUE INDEX IF NOT EXISTS queue_jobs_running ON queue_jobs(queue) WHERE state = 'running';" +
  // F-185-T34: the owner's one approval of a queue, bound to its runner and model, until a time or until stopped.
  'CREATE TABLE IF NOT EXISTS queue_standing(id TEXT PRIMARY KEY, queue INTEGER NOT NULL, runner TEXT NOT NULL, ' +
  "model TEXT NOT NULL, until TEXT, steps INTEGER, approval TEXT, state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','ended')), " +
  'reason TEXT, created TEXT NOT NULL, decided TEXT);' +
  // One live queue grant (waiting for its card, or approved) per queue.
  "CREATE UNIQUE INDEX IF NOT EXISTS queue_standing_live ON queue_standing(queue) WHERE state IN ('proposed', 'approved')";

/** F-185-T34: the states of a queue grant: its card waits, approved, declined or expired, or ended (Pause, Stop, end). */
export type StandingState = 'proposed' | 'approved' | 'refused' | 'ended';

/** F-185-T34: one approval for a queue: each next batch starts and each of its jobs' PRs opens with no card. */
export interface StandingGrant {
  id: string;
  queue: number;
  runner: Runner;
  model: string;
  /** When it ends (ISO time); null: until the owner pauses or stops the queue. */
  until: string | null;
  /** Review of #1888: the number of steps it starts (a + Queue run of N steps); null: no count. */
  steps: number | null;
  approval: string | null;
  state: StandingState;
  reason: string | null;
  created: string;
  decided: string | null;
}

interface GrantRow extends Omit<QueueGrant, 'steps' | 'switchTo'> {
  steps: string;
  switch_to: Runner | null;
}
const toGrant = ({ switch_to, ...r }: GrantRow): QueueGrant => ({
  ...r,
  steps: JSON.parse(r.steps) as CardStep[],
  switchTo: switch_to ?? null,
});
const JOB_COLUMNS =
  'queue, batch, step, job_id AS jobId, runner, model, state, round, reason, started, ended, cause, ' +
  'reset_at AS resetAt, notified, stopped, grant_id AS "grant" FROM queue_jobs';
/** F-221-T01, additive: a job's end cause, a limit's reset and the Stuck message's mark; F-164-T93: a queue Stop. */
const JOB_END_COLUMNS = ['cause', 'reset_at', 'notified', 'stopped', 'grant_id'];

/** B-439-T06: each runner's newest job start; empty where the queue tables do not exist yet. */
export function runnerLastStarts(db: DatabaseSync): Map<string, string> {
  try {
    const rows = db.prepare('SELECT runner, max(started) AS started FROM queue_jobs GROUP BY runner').all() as {
      runner: string;
      started: string;
    }[];
    return new Map(rows.map((r) => [r.runner, r.started]));
  } catch {
    return new Map();
  }
}

/** B-512-T01: the newest Codex queue job that failed on its usage limit; null once a later one got through. */
export function codexLimitHit(db: DatabaseSync): CodexLimitHit | null {
  try {
    const row = db
      .prepare(
        "SELECT ended AS at, reset_at AS resetAt, cause FROM queue_jobs WHERE runner = 'codex' AND (state = 'ended' OR cause = 'quota') AND ended IS NOT NULL ORDER BY ended DESC LIMIT 1",
      )
      .get() as (CodexLimitHit & { cause: string | null }) | undefined;
    return row?.cause === 'quota' ? { at: row.at, resetAt: row.resetAt } : null;
  } catch {
    return null;
  }
}

export class QueueGrants {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
    const have = new Set((db.prepare('PRAGMA table_info(queue_jobs)').all() as { name: string }[]).map((c) => c.name));
    for (const c of JOB_END_COLUMNS) if (!have.has(c)) db.exec(`ALTER TABLE queue_jobs ADD COLUMN ${c} TEXT`);
    // F-185-T34, additive: the queue grant a batch was started under.
    const grantColumns = (db.prepare('PRAGMA table_info(queue_grants)').all() as { name: string }[]).map((c) => c.name);
    if (!grantColumns.includes('cover')) db.exec('ALTER TABLE queue_grants ADD COLUMN cover TEXT');
    // F-221-T02, additive: the round's card was a switch offer.
    if (!grantColumns.includes('switch_to')) db.exec('ALTER TABLE queue_grants ADD COLUMN switch_to TEXT');
    const standingColumns = (db.prepare('PRAGMA table_info(queue_standing)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    if (!standingColumns.includes('steps')) db.exec('ALTER TABLE queue_standing ADD COLUMN steps INTEGER');
  }

  /** F-185-T34: the queue's live grant (its card waits, or approved), else its newest one; null when it never had one. */
  standing(queue: number): StandingGrant | null {
    const r = this.db
      .prepare(
        "SELECT * FROM queue_standing WHERE queue = ? ORDER BY state IN ('proposed', 'approved') DESC, created DESC, rowid DESC LIMIT 1",
      )
      .get(queue) as StandingGrant | undefined;
    return r ? { ...r } : null;
  }

  /** F-185-T34: a queue grant by its id. */
  standingById(id: string): StandingGrant | null {
    const r = this.db.prepare('SELECT * FROM queue_standing WHERE id = ?').get(id) as StandingGrant | undefined;
    return r ? { ...r } : null;
  }

  /**
   * F-185-T34: claims the queue's grant before its card is made; null while the queue has a live one, so only one card
   * is ever made.
   */
  proposeStanding(
    queue: number,
    choice: { runner: Runner; model: string; until: string | null; steps: number | null },
    now = new Date(),
  ): StandingGrant | null {
    const id = randomUUID();
    const changed = this.db
      .prepare(
        "INSERT OR IGNORE INTO queue_standing(id, queue, runner, model, until, steps, approval, state, reason, created) VALUES(?, ?, ?, ?, ?, ?, NULL, 'proposed', NULL, ?)",
      )
      .run(id, queue, choice.runner, choice.model, choice.until, choice.steps, now.toISOString()).changes;
    return changed ? this.standingById(id) : null;
  }

  /** F-185-T34: the card made for a proposed queue grant. */
  setStandingApproval(id: string, approval: string): void {
    this.db
      .prepare("UPDATE queue_standing SET approval = ? WHERE id = ? AND state = 'proposed' AND approval IS NULL")
      .run(approval, id);
  }

  /** F-185-T34: the owner approved the card: only the proposed grant waiting for that very card. */
  approveStanding(id: string, approval: string, now = new Date()): boolean {
    return (
      this.db
        .prepare(
          "UPDATE queue_standing SET state = 'approved', decided = ? WHERE id = ? AND state = 'proposed' AND approval = ?",
        )
        .run(now.toISOString(), id, approval).changes > 0
    );
  }

  /** F-185-T34: a proposed queue grant is refused (its card declined, expired or never made), with the reason. */
  refuseStanding(id: string, reason: string, now = new Date()): void {
    this.db
      .prepare(
        "UPDATE queue_standing SET state = 'refused', reason = ?, decided = ? WHERE id = ? AND state = 'proposed'",
      )
      .run(reason.slice(0, 500), now.toISOString(), id);
  }

  /**
   * F-185-T34: the queue's live grant ends (Pause, Stop, its end time, a changed runner or model), and the batch it
   * started takes no more steps: that batch's grant is interrupted, so the next start asks for a new card.
   */
  endStanding(queue: number, reason: string, now = new Date()): void {
    const at = now.toISOString();
    this.db
      .prepare(
        "UPDATE queue_standing SET state = 'ended', reason = ?, decided = ? WHERE queue = ? AND state IN ('proposed', 'approved')",
      )
      .run(reason.slice(0, 500), at, queue);
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'interrupted', reason = ?, decided = ? WHERE queue = ? AND state = 'approved' AND cover IS NOT NULL",
      )
      .run(reason.slice(0, 500), at, queue);
  }

  /** Review of #1888: the distinct steps started under a queue grant (a retry of a step counts once). */
  stepsUsed(id: string): string[] {
    return (
      this.db.prepare('SELECT DISTINCT step FROM queue_jobs WHERE grant_id = ?').all(id) as { step: string }[]
    ).map((r) => r.step);
  }

  /** Review of #1888: the grant may start this step: no step count, the step already started under it, or room left. */
  stepAllowed(s: StandingGrant, step: string): boolean {
    if (s.steps === null) return true;
    const used = this.stepsUsed(s.id);
    return used.includes(step) || used.length < s.steps;
  }

  /**
   * B-602: the jobs a queue limited to N may still start (`left`), and the steps it started already (`started`); null
   * with no limit. From its grant while that holds or once its jobs are used up (only a save goes on), else `steps`, the
   * limit its setting gives the next grant.
   */
  jobLimit(queue: number, steps: number | null, now = new Date()): { left: number; started: string[] } | null {
    const s = this.standing(queue);
    const started = s?.steps ? this.stepsUsed(s.id) : [];
    const usedUp = s?.state === 'ended' && s.steps !== null && started.length >= s.steps;
    if (s && (s.state === 'proposed' || usedUp || this.standingLive(s, now)))
      return s.steps === null ? null : { left: Math.max(0, s.steps - started.length), started };
    return steps === null ? null : { left: steps, started: [] };
  }

  /** F-185-T34: the queue grant is approved and its end time not reached. */
  standingLive(s: StandingGrant | null, now = new Date()): s is StandingGrant {
    return !!s && s.state === 'approved' && (s.until === null || s.until > now.toISOString());
  }

  /** F-185-T34: a proposed batch grant gets its start card, approved under a queue grant. */
  setCover(queue: number, batch: number, round: number, approval: string, standing: string): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET approval = ?, cover = ? WHERE queue = ? AND batch = ? AND round = ? AND state = 'proposed' AND approval IS NULL",
      )
      .run(approval, standing, queue, batch, round);
  }

  /**
   * F-185-T34: the live queue grant that covers a finished job's push, or null (the owner's card then decides): the job
   * is a queue job of a batch started under that grant (this round, the step on its card), on the grant's runner and
   * model, and the push is of the job's own branch from the job's own worktree in the step's repository
   * (`<repo>.worktrees/job-<id>`, the repository's path from `repoPath`).
   */
  pushCover(
    jobId: string,
    push: { branch: string; worktreePath: string },
    repoPath: (repo: string) => string | undefined,
    count: number,
    now = new Date(),
  ): StandingGrant | null {
    const job = this.db.prepare(`SELECT ${JOB_COLUMNS} WHERE job_id = ?`).get(jobId) as QueueJob | undefined;
    // Review of #1888: a queue above the count runs on no grant.
    if (!job || job.queue > count) return null;
    const grant = this.get(job.queue, job.batch);
    if (!grant?.cover || !['approved', 'ended'].includes(grant.state) || grant.round !== job.round) return null;
    const entry = grant.steps.find((s) => s.step === job.step);
    if (!entry) return null;
    const s = this.standingById(grant.cover);
    if (!this.standingLive(s, now) || s.queue !== job.queue) return null;
    if (s.runner !== job.runner || s.model !== job.model) return null;
    const repo = repoPath(entry.repo);
    if (!repo || push.branch !== `coding/${jobId}`) return null;
    const own = join(dirname(resolve(repo)), `${basename(resolve(repo))}.worktrees`, `job-${jobId}`);
    return resolve(push.worktreePath) === own ? s : null;
  }

  get(queue: number, batch: number): QueueGrant | null {
    const r = this.db.prepare('SELECT * FROM queue_grants WHERE queue = ? AND batch = ?').get(queue, batch) as
      GrantRow | undefined;
    return r ? toGrant({ ...r }) : null;
  }

  /**
   * Claims the card for a batch before it is made: a new `proposed` grant, or a refused or interrupted one proposed
   * again (a new round, the old approval forgotten). Null when another tick holds it: only one card is ever made.
   * F-221-T02: `switchTo` marks the round's card as the offer of another runner while a limit holds the queue.
   */
  propose(
    queue: number,
    batch: number,
    frozen: string,
    steps: CardStep[],
    now = new Date(),
    switchTo: Runner | null = null,
  ): QueueGrant | null {
    const at = now.toISOString();
    const changed =
      this.db
        .prepare(
          "INSERT INTO queue_grants(queue, batch, frozen, approval, state, steps, round, reason, created, switch_to) VALUES(?, ?, ?, NULL, 'proposed', ?, 1, NULL, ?, ?) " +
            "ON CONFLICT(queue, batch) DO UPDATE SET state = 'proposed', approval = NULL, frozen = excluded.frozen, " +
            'steps = excluded.steps, round = round + 1, reason = NULL, created = excluded.created, decided = NULL, ' +
            "switch_to = excluded.switch_to WHERE state IN ('refused', 'interrupted')",
        )
        .run(queue, batch, frozen, JSON.stringify(steps), at, switchTo).changes > 0;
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

  /**
   * B-490-T01: a queue.coverBatch call that timed out (its outcome unknown) or that a full process queue never sent: the
   * claim is let go as interrupted, so the next pass covers the batch again with no save. One the nervous process did
   * cover is approved already and stays so.
   */
  retry(queue: number, batch: number, reason: string, now = new Date()): void {
    this.db
      .prepare(
        "UPDATE queue_grants SET state = 'interrupted', reason = ?, decided = ? WHERE queue = ? AND batch = ? AND state = 'proposed'",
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
    job: {
      queue: number;
      batch: number;
      step: string;
      runner: string;
      model: string;
      round: number;
      grant?: string | null;
    },
    now = new Date(),
  ): string {
    const claim = `claim-${randomUUID()}`;
    this.db
      .prepare(
        "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, reason, started, grant_id) VALUES(?, ?, ?, ?, ?, ?, 'running', ?, NULL, ?, ?)",
      )
      .run(
        job.queue,
        job.batch,
        job.step,
        claim,
        job.runner,
        job.model,
        job.round,
        now.toISOString(),
        job.grant ?? null,
      );
    return claim;
  }

  /** B-516-T05: takes back the claim of a job that never began: its repository was held. */
  dropClaim(claim: string): void {
    this.db.prepare("DELETE FROM queue_jobs WHERE job_id = ? AND state = 'running'").run(claim);
  }

  setJobId(claim: string, jobId: string): void {
    this.db.prepare('UPDATE queue_jobs SET job_id = ? WHERE job_id = ?').run(jobId, claim);
  }

  /** A running job ends (the nervous process's job-end callback, or a start that threw). */
  endJob(jobId: string, state: 'ended' | 'failed', reason: string | null, now = new Date(), end: JobEnd = {}): void {
    // B-551-T01: a job sent back may have marked its own step done; the step is open again, so the queue retries it
    // (B-582: or leaves it out).
    if (end.cause === 'test-first' || end.cause === 'fix-missing' || end.cause === 'use-limit')
      this.db
        .prepare(
          "UPDATE queue_steps SET state = 'open', pr = NULL, note = NULL, updated = ? WHERE state = 'done' AND (queue, batch, step) IN " +
            "(SELECT queue, batch, step FROM queue_jobs WHERE job_id = ? AND state = 'running')",
        )
        .run(now.toISOString(), jobId);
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
