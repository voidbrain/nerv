/**
 * F-185-T04 (docs/design/F-185-T04.md, "Data shape"): the owner's consent to run a queue's batch and the coding jobs
 * started under it, in NERV's SQLite beside the batches (operational state). One grant per queue and batch: its key is
 * the no-duplicate-card rule. Plain TypeScript; the tables are created when missing, so no migration.
 */
import { isPressedWindow, type GoesOn, type Subscription, type WindowHold } from './window-hold.ts';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import type { RunFailureCause } from './queue-health.ts';
import type { Runner } from './queue-runs.ts';
import type { QueueSetAction } from './queue-setting.ts';
import { coversModel, type CardStep } from './step-tier.ts';
import type { CodexLimitHit } from './usage-allowance.ts';

export const GRANT_STATES = ['proposed', 'approved', 'refused', 'interrupted', 'ended'] as const;
export type GrantState = (typeof GRANT_STATES)[number];
export type QueueJobState = 'running' | 'ended' | 'failed' | 'interrupted';
/**
 * F-221-T01: why a job ended failed, as the job's own end says it (never read from an agent's summary): a run
 * failure, a stop by the owner, or a usage limit whose session resumes itself (F-090-T04).
 */
/** B-640-T01: 'package': NERV could not add the package that the job asked for. */
export type JobEndCause = RunFailureCause | 'cancelled' | 'session-resume' | 'package';
export interface JobEnd {
  cause?: JobEndCause;
  /** When the usage limit resets (ISO time). */
  resetAt?: string;
}

export type { CardStep };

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
  // F-185-T34, F-268: the owner's Save of a queue, bound to its runner, model and base, until a time or another Save.
  'CREATE TABLE IF NOT EXISTS queue_standing(id TEXT PRIMARY KEY, queue INTEGER NOT NULL, runner TEXT NOT NULL, ' +
  "model TEXT NOT NULL, until TEXT, steps INTEGER, approval TEXT, state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','ended')), " +
  'reason TEXT, created TEXT NOT NULL, decided TEXT);' +
  // F-268-T07: when NERV said that a subscription's use cannot be read.
  'CREATE TABLE IF NOT EXISTS queue_windows(provider TEXT PRIMARY KEY, unread TEXT);' +
  // F-268-T08: until when a queue goes on past 90% of a subscription's window (the owner's press).
  'CREATE TABLE IF NOT EXISTS queue_go_on(queue INTEGER NOT NULL, provider TEXT NOT NULL, until TEXT, approval TEXT NOT NULL, ' +
  'PRIMARY KEY(queue, provider));' +
  // B-602-T03: where a queue on opencode-local's run began: the last job row (rowid) at its Save.
  'CREATE TABLE IF NOT EXISTS queue_runs(queue INTEGER PRIMARY KEY, after INTEGER NOT NULL);' +
  // B-512-T02: how a Codex job started by hand (no queue row) ended, for the header's limit reading.
  'CREATE TABLE IF NOT EXISTS hand_codex_ends(job_id TEXT PRIMARY KEY, state TEXT NOT NULL, ended TEXT NOT NULL, ' +
  'cause TEXT, reset_at TEXT);' +
  // One live queue grant (waiting for its card, or approved) per queue.
  "CREATE UNIQUE INDEX IF NOT EXISTS queue_standing_live ON queue_standing(queue) WHERE state IN ('proposed', 'approved')";

/** F-185-T34: the states of a queue grant. F-268: a new one is approved at once; the others ended or are from before. */
export type StandingState = 'proposed' | 'approved' | 'refused' | 'ended';

/** F-185-T34: one approval for a queue (the owner's Save): each next batch starts and each job's PR opens with no card. */
export interface StandingGrant {
  id: string;
  queue: number;
  runner: Runner;
  model: string;
  /** When it ends (ISO time); null: no end. */
  until: string | null;
  /** Review of #1888: the number of steps it starts (a + Queue run of N steps); null: no count. */
  steps: number | null;
  /** F-185-T25: the strongest model its Save said a step's tier may pick; null: it said none, so no tier picks one. */
  told: string | null;
  /** F-268-T03: the base it was saved on (null: none configured, or from before); on another base it holds nothing. */
  base: string | null;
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
const hide = (s: string | null): string | null => (s === null ? null : redactOutput(s));
const toGrant = ({ switch_to, ...r }: GrantRow): QueueGrant => ({
  ...r,
  reason: hide(r.reason),
  steps: JSON.parse(r.steps) as CardStep[],
  switchTo: switch_to ?? null,
});
const toJob = (r: QueueJob): QueueJob => ({ ...r, reason: hide(r.reason) });
const toStanding = (r: StandingGrant): StandingGrant => ({ ...r, reason: hide(r.reason) });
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

/**
 * B-512-T01: the newest Codex job, in a queue or (B-512-T02) by hand, that failed on its usage limit; null once a later
 * one got through.
 */
export function codexLimitHit(db: DatabaseSync): CodexLimitHit | null {
  const newest = (sql: string) => {
    try {
      return db.prepare(sql).get() as (CodexLimitHit & { cause: string | null }) | undefined;
    } catch {
      return undefined;
    }
  };
  const queued = newest(
    "SELECT ended AS at, reset_at AS resetAt, cause FROM queue_jobs WHERE runner = 'codex' AND (state = 'ended' OR cause = 'quota') AND ended IS NOT NULL ORDER BY ended DESC LIMIT 1",
  );
  const byHand = newest(
    "SELECT ended AS at, reset_at AS resetAt, cause FROM hand_codex_ends WHERE state = 'ended' OR cause = 'quota' ORDER BY ended DESC LIMIT 1",
  );
  const row = queued && byHand ? (byHand.at > queued.at ? byHand : queued) : (queued ?? byHand);
  return row?.cause === 'quota' ? { at: row.at, resetAt: row.resetAt } : null;
}

/** B-614: whether this job goes on after its usage limit when its step starts: the card's runner and model are its own. */
export const resumes = (job: QueueJob, entry: Pick<CardStep, 'runner' | 'model'>): boolean =>
  job.state === 'failed' && job.cause === 'session-resume' && job.runner === entry.runner && job.model === entry.model;

export class QueueGrants {
  private readonly db: DatabaseSync;
  private readonly base: () => string | null;
  constructor(db: DatabaseSync, base: () => string | null = () => null) {
    this.db = db;
    this.base = base;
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
    for (const c of ['base', 'told'])
      if (!standingColumns.includes(c)) db.exec(`ALTER TABLE queue_standing ADD COLUMN ${c} TEXT`);
  }

  /** F-268-T08: the owner's Go on anyway for a queue, until the subscription's window renews; null takes it back. */
  setGoOn(queue: number, provider: Subscription, until: string | null, approval: string): void {
    this.db
      .prepare(
        'INSERT INTO queue_go_on(queue, provider, until, approval) VALUES(?, ?, ?, ?) ON CONFLICT(queue, provider) DO UPDATE SET until = excluded.until, approval = excluded.approval',
      )
      .run(queue, provider, until, approval);
  }
  /** The presses of a queue that have not ended at `now`; each counts only for its own window (`goesOn`). */
  presses(queue: number, now: Date): GoesOn[] {
    const rows = this.db
      .prepare('SELECT provider, until FROM queue_go_on WHERE queue = ? AND until > ? ORDER BY provider')
      .all(queue, now.toISOString()) as unknown as GoesOn[];
    return rows.map(({ provider, until }) => ({ provider, until }));
  }
  /** Whether the owner's press moves the queue past the 90% that holds now (`hold`). */
  goesOn(queue: number, provider: Subscription, hold: WindowHold, now: Date): boolean {
    return this.presses(queue, now).some((p) => p.provider === provider && isPressedWindow(p.until, hold));
  }
  /** A queue that is removed, or whose agent changes, loses its presses: one added again starts with none. */
  clearGoOn(queue: number): void {
    this.db.prepare('DELETE FROM queue_go_on WHERE queue = ?').run(queue);
  }
  /** F-268-T07: marks that the subscription's use cannot be read; true the first time since it last could. */
  markUnread(provider: string, now: Date): boolean {
    return (
      this.db
        .prepare(
          'INSERT INTO queue_windows(provider, unread) VALUES(?, ?) ON CONFLICT(provider) DO UPDATE SET unread = excluded.unread WHERE unread IS NULL',
        )
        .run(provider, now.toISOString()).changes > 0
    );
  }
  markRead(provider: string): void {
    this.db.prepare('UPDATE queue_windows SET unread = NULL WHERE provider = ? AND unread IS NOT NULL').run(provider);
  }

  /** F-185-T34: the queue's live grant, else its newest one; null when it never had one. */
  standing(queue: number): StandingGrant | null {
    const r = this.db
      .prepare(
        "SELECT * FROM queue_standing WHERE queue = ? ORDER BY state IN ('proposed', 'approved') DESC, created DESC, rowid DESC LIMIT 1",
      )
      .get(queue) as StandingGrant | undefined;
    return r ? toStanding(r) : null;
  }

  /** F-185-T34: a queue grant by its id. */
  standingById(id: string): StandingGrant | null {
    const r = this.db.prepare('SELECT * FROM queue_standing WHERE id = ?').get(id) as StandingGrant | undefined;
    return r ? toStanding(r) : null;
  }

  /** F-268-T03: the owner's Save, approved in the Ledger as `approval`, takes the place of the queue's grant. */
  setStanding(
    s: Pick<QueueSetAction, 'queue' | 'runner' | 'model' | 'until' | 'steps' | 'told' | 'base'>,
    approval: string,
    now = new Date(),
  ): void {
    const { queue, runner, model, until = null, steps = null, told = null, base } = s;
    const at = now.toISOString();
    this.endStanding(queue, 'the owner saved the queue again', now);
    this.db
      .prepare(
        "INSERT INTO queue_standing(id, queue, runner, model, until, steps, told, base, approval, state, created, decided) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?)",
      )
      .run(randomUUID(), queue, runner, model, until, steps, told, base, approval, at, at);
  }

  /**
   * F-185-T34: the queue's live grant ends (its end time, another Save, a runner or model changed with none), and the
   * batch it started takes no more steps: that batch's grant is interrupted, so the next start needs a grant that holds.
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

  /**
   * F-268-T04: a Save ends a batch with a start card of its own (an unsandboxed queue's, or a switch to another agent),
   * approved or still asking: it takes no more steps, and its running job goes on. The cards that may still wait.
   */
  endOwnBatch(queue: number, reason: string, now = new Date()): string[] {
    const own = "queue = ? AND cover IS NULL AND state IN ('proposed', 'approved')";
    const cards = this.db
      .prepare(`SELECT approval FROM queue_grants WHERE ${own} AND state = 'proposed' AND approval IS NOT NULL`)
      .all(queue) as { approval: string }[];
    this.db
      .prepare(`UPDATE queue_grants SET state = 'interrupted', reason = ?, decided = ? WHERE ${own}`)
      .run(reason.slice(0, 500), now.toISOString(), queue);
    return cards.map((c) => c.approval);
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

  /** F-268: when the queue last moved: its last job's end, or its grant's last change; null when it has neither. */
  lastMoved(queue: number): string | null {
    const r = this.db
      .prepare(
        'SELECT max(at) AS at FROM (SELECT ended AS at FROM queue_jobs WHERE queue = ? UNION ALL SELECT decided FROM queue_standing WHERE queue = ?)',
      )
      .get(queue, queue) as { at: string | null };
    return r.at;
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
    if (s && (usedUp || this.standingLive(s, now)))
      return s.steps === null ? null : { left: Math.max(0, s.steps - started.length), started };
    return steps === null ? null : { left: steps, started: [] };
  }

  /**
   * B-602-T03: the owner's Save of a queue on opencode-local starts its run: the jobs before it count for none of it.
   * `goesOn`: a run already marked keeps its start.
   */
  startRun(queue: number, goesOn: boolean): void {
    this.db
      .prepare(
        'INSERT INTO queue_runs(queue, after) VALUES(?, (SELECT COALESCE(MAX(rowid), 0) FROM queue_jobs)) ON CONFLICT(queue) ' +
          (goesOn ? 'DO NOTHING' : 'DO UPDATE SET after = excluded.after'),
      )
      .run(queue);
  }

  /**
   * B-602-T03: the jobs a queue on opencode-local limited to `steps` may still start: the steps it started since its
   * Save (a retry counts once); `steps` when no Save marked its run, null with no limit.
   */
  runJobsLeft(queue: number, steps: number | null): number | null {
    if (steps === null) return null;
    const used = this.db
      .prepare(
        'SELECT COUNT(DISTINCT step) AS n FROM queue_jobs WHERE queue = ? AND rowid > COALESCE((SELECT after FROM queue_runs WHERE queue = ?), 9223372036854775807)',
      )
      .get(queue, queue) as { n: number };
    return Math.max(0, steps - used.n);
  }

  /** F-185-T34: the queue grant is approved on this base and its end time not reached. */
  standingLive(s: StandingGrant | null, now = new Date()): s is StandingGrant {
    return !!s && s.state === 'approved' && s.base === this.base() && (s.until === null || s.until > now.toISOString());
  }

  /** F-268-T04: the queue grant a job was started under still covers that job's own PR, though it may have ended since. */
  coversPr(s: StandingGrant | null): s is StandingGrant {
    return !!s && ['approved', 'ended'].includes(s.state) && s.base === this.base();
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
   * F-185-T34, F-268-T04: the queue grant that covers a finished job's push, or null (the owner's card then decides):
   * the one the job was started under, on that grant's runner and model, also when it ended since (its end, a count
   * lowered, another agent saved); and the push is of the job's own branch from the job's own worktree in the step's
   * repository (`<repo>.worktrees/job-<id>`, the repository's path from `repoPath`).
   */
  pushCover(
    jobId: string,
    push: { branch: string; worktreePath: string },
    repoPath: (repo: string) => string | undefined,
  ): StandingGrant | null {
    const job = this.db.prepare(`SELECT ${JOB_COLUMNS} WHERE job_id = ?`).get(jobId) as QueueJob | undefined;
    if (!job?.grant) return null;
    const s = this.standingById(job.grant);
    if (!this.coversPr(s) || s.queue !== job.queue) return null;
    if (!coversModel(s, job)) return null;
    const repo = repoPath(job.step.slice(0, job.step.indexOf(':')));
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
   * again (a new round, the old approval and its cover forgotten). Null when another tick holds it: only one card is ever made.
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
            "switch_to = excluded.switch_to, cover = NULL WHERE state IN ('refused', 'interrupted')",
        )
        .run(queue, batch, frozen, JSON.stringify(steps), at, switchTo).changes > 0;
    return changed ? this.get(queue, batch) : null;
  }

  /** The card made for a proposed grant of this round; false when the grant no longer waits for it. */
  setApproval(queue: number, batch: number, round: number, approval: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE queue_grants SET approval = ? WHERE queue = ? AND batch = ? AND round = ? AND state = 'proposed'",
        )
        .run(approval, queue, batch, round).changes > 0
    );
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
    return (rows as unknown as QueueJob[]).map(toJob);
  }

  /** The queue's running job, if any. */
  running(queue: number): QueueJob | undefined {
    const r = this.db.prepare(`SELECT ${JOB_COLUMNS} WHERE queue = ? AND state = 'running'`).get(queue) as
      QueueJob | undefined;
    return r && toJob(r);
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

  /** B-614: a job of `step` that waits to go on after its usage limit, its newest, of any round; else undefined. */
  limitedJob(queue: number, batch: number, entry: Pick<CardStep, 'step' | 'runner' | 'model'>): QueueJob | undefined {
    const last = this.jobs(queue, batch)
      .filter((j) => j.step === entry.step)
      .at(-1);
    return last && resumes(last, entry) ? last : undefined;
  }

  /**
   * B-614: the limited job runs again under the grant that holds now: the same row, as its ID names the job's branch.
   * The unique index refuses it beside another running job of the queue.
   */
  reopenLimited(jobId: string, round: number, grant: string | null): void {
    const changed = this.db
      .prepare(
        "UPDATE queue_jobs SET state = 'running', reason = NULL, ended = NULL, cause = NULL, reset_at = NULL, round = ?, grant_id = ? WHERE job_id = ? AND state = 'failed' AND cause = 'session-resume'",
      )
      .run(round, grant, jobId).changes;
    if (!changed) throw new Error(`Job ${jobId} does not wait for its usage limit.`);
  }

  /**
   * B-614: the owner stopped a job that waited for its usage limit, or ran it again himself: its step is his, as after
   * his Stop of a running job, and the queue goes on without trying the old session.
   */
  leaveLimited(jobId: string): void {
    this.db
      .prepare(
        "UPDATE queue_jobs SET cause = 'cancelled', reason = ?, reset_at = NULL WHERE job_id = ? AND state = 'failed' AND cause = 'session-resume'",
      )
      .run('cancelled: the owner took it over while it waited for its usage limit', jobId);
  }

  /**
   * B-614: the job waits for its next turn: the repository was held, NERV is about to update, or it ended just after the
   * queue took the job back.
   */
  limitedAgain(job: Pick<QueueJob, 'jobId' | 'reason' | 'ended' | 'resetAt'>): void {
    this.db
      .prepare(
        "UPDATE queue_jobs SET state = 'failed', reason = ?, ended = ?, cause = 'session-resume', reset_at = ? WHERE job_id = ? AND state = 'running'",
      )
      .run(job.reason, job.ended, job.resetAt, job.jobId);
  }

  setJobId(claim: string, jobId: string): void {
    this.db.prepare('UPDATE queue_jobs SET job_id = ? WHERE job_id = ?').run(jobId, claim);
  }

  /** A running job ends (the nervous process's job-end callback, or a start that threw). */
  endJob(
    jobId: string,
    state: 'ended' | 'failed',
    reason: string | null,
    now = new Date(),
    end: JobEnd = {},
    runner?: string,
  ): void {
    // B-551-T01: a job sent back may have marked its own step done; the step is open again, so the queue retries it
    // (B-582: or leaves it out; F-268-T05: or waits for the day's credit).
    if (
      end.cause === 'test-first' ||
      end.cause === 'fix-missing' ||
      end.cause === 'use-limit' ||
      end.cause === 'day-credit'
    )
      this.db
        .prepare(
          "UPDATE queue_steps SET state = 'open', pr = NULL, note = NULL, updated = ? WHERE state = 'done' AND (queue, batch, step) IN " +
            "(SELECT queue, batch, step FROM queue_jobs WHERE job_id = ? AND state = 'running')",
        )
        .run(now.toISOString(), jobId);
    const { changes } = this.db
      .prepare(
        "UPDATE queue_jobs SET state = ?, reason = ?, ended = ?, cause = ?, reset_at = ? WHERE job_id = ? AND state = 'running'",
      )
      .run(state, reason?.slice(0, 500) ?? null, now.toISOString(), end.cause ?? null, end.resetAt ?? null, jobId);
    // B-512-T02: a Codex job by hand has no queue row; its end is kept apart, for the header's limit reading.
    if (!changes && runner === 'codex')
      this.db
        .prepare('INSERT OR IGNORE INTO hand_codex_ends(job_id, state, ended, cause, reset_at) VALUES(?, ?, ?, ?, ?)')
        .run(jobId, state, now.toISOString(), end.cause ?? null, end.resetAt ?? null);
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
