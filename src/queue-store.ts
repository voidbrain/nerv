/**
 * F-185-T01 (docs/decisions/workshop-v2.md, 5c): each queue's closed batch, kept in NERV's SQLite (operational state,
 * not git), so agents read their batch and write their progress back instead of editing a queue file. Which steps a
 * batch holds comes from src/queues.ts; this module only keeps them. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import {
  BATCH_SIZE,
  batchBudget,
  type BatchBudget,
  awaitsVerification,
  waitsOnPrerequisite,
  openPrerequisites,
  stepAgentHours,
  freezeBatch,
  namedSteps,
  skipMark,
  OPEN_PR_LIMIT,
  prWait,
  type OpenPrCount,
  type PrWait,
} from './queues.ts';
import { RUNNERS, type Runner, queueName } from './queue-runs.ts';
import { nightAfter, nightAt, packNights, parseNightQueue, type NightPlan, type NightQueue } from './night-queue.ts';
import { measuredSpeed, stepHours } from './forecast.ts';
import { redactOutput } from './coding-job-output.ts';
import { QueueGrants } from './queue-grants.ts';
import { transaction } from './sqlite-transaction.ts';
import { toVerify } from './step-state.ts';
import { UNDOABLE_WORDS, type UndoableNeed } from './queue-undoable.ts';

export const QUEUE_STEP_STATES = ['open', 'done', 'skipped'] as const;
export type QueueStepState = (typeof QUEUE_STEP_STATES)[number];

export interface QueueBatchStep {
  step: string;
  state: QueueStepState;
  pr: number | null;
  note: string | null;
  updated: string | null;
  /** F-185-T07: the brief the freeze gave this step ("after item 2"); absent when it gave none. */
  brief?: string;
}

export interface QueueBatch {
  queue: number;
  batch: number;
  frozen: string;
  /** F-185-T07: the freeze's batch note ("harness code: PR, no landing"); absent when it gave none. */
  note?: string;
  steps: QueueBatchStep[];
}

/** F-185-T07: what a freeze says besides its steps, which the hand-edited queue file used to hold. */
export interface FreezeNotes {
  note?: string | null;
  /** A brief per step of the batch, by step reference. */
  briefs?: Readonly<Record<string, string>>;
}

export const SWEEP_STATES = ['open', 'done', 'skipped'] as const;

/**
 * B-482: a late sweep's verdict on a done step whose batch had closed: close (its evidence is complete), owner (only the
 * owner can check it: a look, the phone, a device), wait (its PR is open or its CI unfinished: asked again later).
 */
export const LATE_VERDICTS = ['close', 'owner', 'wait'] as const;
export type LateVerdict = (typeof LATE_VERDICTS)[number];
export interface LateSweep {
  step: string;
  pr: number | null;
  verdict: LateVerdict;
  reason: string;
  checked: string;
  /** When the owner was told (close and owner verdicts); null until then. */
  said: string | null;
}
/** B-482: a done step is swept again for this many days after it was done. */
const LATE_SWEEP_DAYS = 14;
export type SweepState = (typeof SWEEP_STATES)[number];

/** F-185-T05: a batch's closing: its sweep after the steps, then its report. Kept beside the steps, never among them. */
export interface QueueClosing {
  batch: number;
  sweep: SweepState;
  note: string | null;
  updated: string | null;
  report: string | null;
  written: string | null;
}

/**
 * B-368-T02: the agent outside NERV's runner that runs the batch (`nerv queue N start STEP --runner R`): its runner,
 * the step it runs since when, and when it ended (null while it runs).
 */
export interface QueueAgent {
  runner: Runner;
  step: string;
  since: string;
  ended: string | null;
}

/** F-185-T14: a served batch, with its closing and the closing (with its report) of the batch before. */
export interface ServedQueueBatch extends QueueBatch {
  /** B-368-T02: the agent that said it runs this batch, if any. */
  agent: QueueAgent | null;
  closing: QueueClosing | null;
  previous: QueueClosing | null;
  /** F-185-T16: the steps skipped in the batch before and carried into this one, with that skip's reason. */
  carried: { step: string; from: number; reason: string | null }[];
  /** F-185-T17: the queue's batch budget and its basis, which the Timeline shows. */
  budget: BatchBudget;
}

/** F-185-T17: what a batch report says of the batch's effort. */
export interface BatchEffort {
  /** The agent hours the batch took. */
  hours: number;
  /** The agent's context ran out before the batch ended. */
  contextOut: boolean;
}

/** F-181-T31: a batch before its queue's latest, with when it ended. */
export interface PastQueueBatch extends QueueBatch {
  /** The latest of its frozen time, its steps' updates, its sweep and its report. */
  ended: string;
}

/** F-185-T14: what `next` did: the batch it froze, or why it froze nothing (`batch` is then the latest). */
export interface QueueNext {
  frozen: boolean;
  batch: QueueBatch | null;
  note: string;
}

/**
 * B-435-T04: why a step that could be work is not frozen: it waits on a prerequisite still open (`on`), is held by
 * another queue's batch, is done in a batch whose PR is still open, is drafted for a night, waits on a release of `on`,
 * or was skipped twice, or (B-445-T01, `once`) skipped with nothing changed for it since, or (B-467) its task file says a
 * job cannot finish it; `none` when no step in the graph is ready for an agent at all.
 */
export type StuckReason =
  | { kind: 'prerequisite'; step: string; on: string }
  | { kind: 'queue'; step: string; queue: number }
  | { kind: 'pr'; step: string; pr: number }
  | { kind: 'night'; step: string }
  | { kind: 'release'; step: string; on: string }
  | { kind: 'skipped'; step: string; note: string; once?: true }
  | { kind: 'undoable'; step: string; need: UndoableNeed }
  | { kind: 'none' };

/** B-435-T04: a stuck queue's reasons, kept until a batch is frozen; `said` is when its card went out. */
export interface QueueStuck {
  queue: number;
  reasons: StuckReason[];
  since: string;
  said: string | null;
}

/** B-445-T05: the taken steps a freeze note names, the first in Workshop order. */
const TAKEN_SAID = 5;
/** F-252-T01: how a verify queue's brief begins; a step once frozen with it is not frozen to verify again. */
export const VERIFY_BRIEF = 'verify and close (implemented):';

/** B-435-T04: the reasons kept for a stuck queue, the first in Workshop order. */
const STUCK_REASONS = 10;

/**
 * F-164-T93: the owner's control on a queue, one source for every page: Paused (its running step finishes, it takes
 * no more) or Stopped (its running job was stopped; the step goes back to Ready). No row: it runs.
 */
/** F-185-T43: why a removed queue's open steps are skipped. */
const REMOVED_NOTE = 'its queue was removed';
export const QUEUE_CONTROLS = ['paused', 'stopped'] as const;
export type QueueControl = (typeof QUEUE_CONTROLS)[number];
export interface QueueControlRow {
  queue: number;
  control: QueueControl;
  since: string;
  /** F-185-T43: stopped and taken off the River: Resume all leaves it, only its own Bring back returns it. */
  removed?: true;
}

/** The headings a batch report holds (docs/design/F-185-T05.md); `nerv queue N report --template` prints them. */
export const REPORT_HEADINGS = ['Landed', 'Failed', 'Waiting on the owner', 'Next batch'] as const;
export const REPORT_MAX = 8000;

/** B-602: why a queue limited to N jobs that started them all freezes nothing more. */
export const JOBS_USED_UP = "the queue's jobs are used up: nothing frozen until the owner saves it again.";

const MAX_QUEUES = 8;
const DAY = 86_400_000;

/**
 * B-283-T02: the queues that ran each day before NERV kept its queue history, from the evening queue file
 * (~/nerv-nights/antigravity-queue.md: one queue on 6 December 2026, two on the 7th and the 8th). Any other earlier
 * day ran one.
 */
const QUEUES_BEFORE_HISTORY: Readonly<Record<string, number>> = {
  '2026-12-06': 1,
  '2026-12-07': 2,
  '2026-12-08': 2,
};
const STEP = /^[^\s:]{1,100}:[^\s]{1,100}$/;
const hide = (s: string | null): string | null => (s === null ? null : redactOutput(s));
const hideStuckReason = (r: StuckReason): StuckReason =>
  r.kind === 'skipped' ? { ...r, note: redactOutput(r.note) } : r;

function checkQueue(queue: number): void {
  if (!Number.isInteger(queue) || queue < 1 || queue > MAX_QUEUES)
    throw new Error(`A queue is a whole number from 1 to ${MAX_QUEUES}.`);
}

export interface BusyHold {
  since: number;
  seen: number;
  said: 'info' | 'important' | null;
}

export class QueueStore {
  private readonly db: DatabaseSync;
  /** F-185-T04: the owner's start cards and the coding jobs started under them (tables created when missing). */
  readonly grants: QueueGrants;
  /** `base`: this base's id, read when a grant is checked (F-268-T03: a queue saved on another base starts nothing here). */
  constructor(db: DatabaseSync, base: () => string | null = () => null) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS queue_batches(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, ' +
        'PRIMARY KEY(queue, batch));' +
        'CREATE TABLE IF NOT EXISTS queue_steps(queue INTEGER NOT NULL, batch INTEGER NOT NULL, position INTEGER NOT NULL, ' +
        'step TEXT NOT NULL, state TEXT NOT NULL, pr INTEGER, note TEXT, updated TEXT, PRIMARY KEY(queue, batch, step));' +
        // F-185-T05: its own table, so no reader of the steps (nor an older service) sees the closing.
        'CREATE TABLE IF NOT EXISTS queue_closings(queue INTEGER NOT NULL, batch INTEGER NOT NULL, sweep TEXT NOT NULL, ' +
        'sweep_note TEXT, sweep_updated TEXT, report TEXT, report_written TEXT, PRIMARY KEY(queue, batch), ' +
        'FOREIGN KEY(queue, batch) REFERENCES queue_batches(queue, batch));' +
        // B-368-T02: the agent outside NERV's runner on each batch, one row per batch.
        'CREATE TABLE IF NOT EXISTS queue_agents(queue INTEGER NOT NULL, batch INTEGER NOT NULL, runner TEXT NOT NULL, ' +
        'step TEXT NOT NULL, since TEXT NOT NULL, ended TEXT, PRIMARY KEY(queue, batch));' +
        // F-185-T07: the freeze's batch note and step briefs, in their own tables as the closings are.
        'CREATE TABLE IF NOT EXISTS queue_batch_notes(queue INTEGER NOT NULL, batch INTEGER NOT NULL, note TEXT NOT NULL, ' +
        'PRIMARY KEY(queue, batch));' +
        'CREATE TABLE IF NOT EXISTS queue_step_briefs(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, ' +
        'brief TEXT NOT NULL, PRIMARY KEY(queue, batch, step));' +
        // F-170-T15: a queue marked night, with its runner, model and hours; its drafts wait for the owner's Confirm.
        'CREATE TABLE IF NOT EXISTS queue_nights(queue INTEGER PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, ' +
        'from_time TEXT NOT NULL, to_time TEXT NOT NULL);' +
        // F-185-T17: a batch report's hours done and whether the agent's context ran out, for the batch budget.
        'CREATE TABLE IF NOT EXISTS queue_batch_effort(queue INTEGER NOT NULL, batch INTEGER NOT NULL, hours REAL NOT NULL, ' +
        'context_out INTEGER NOT NULL, PRIMARY KEY(queue, batch));' +
        'CREATE TABLE IF NOT EXISTS queue_drafts(queue INTEGER NOT NULL, step TEXT NOT NULL, position INTEGER NOT NULL, ' +
        'PRIMARY KEY(queue, step));' +
        // F-164-T93: Pause, Stop and Resume, one row per controlled queue.
        'CREATE TABLE IF NOT EXISTS queue_controls(queue INTEGER PRIMARY KEY, ' +
        "control TEXT NOT NULL CHECK(control IN ('paused','stopped')), since TEXT NOT NULL);" +
        // B-435-T04: a queue whose last freeze found nothing to run, with why; `said` once its card went out.
        'CREATE TABLE IF NOT EXISTS queue_stuck(queue INTEGER PRIMARY KEY, reasons TEXT NOT NULL, causes TEXT NOT NULL, ' +
        'since TEXT NOT NULL, ' +
        'said TEXT);' +
        // B-445-T01: what a step's latest skip depended on when it was made (skipMark), and how many skips in a row had
        // that same mark; and the mark of each open batch step as the supervisor last read the graph.
        'CREATE TABLE IF NOT EXISTS queue_skip_marks(step TEXT PRIMARY KEY, mark TEXT NOT NULL, skips INTEGER NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS queue_seen_marks(step TEXT PRIMARY KEY, mark TEXT NOT NULL);' +
        // B-482: each late sweep's latest verdict on a done step of a closed batch.
        'CREATE TABLE IF NOT EXISTS queue_late_sweeps(step TEXT PRIMARY KEY, pr INTEGER, verdict TEXT NOT NULL, ' +
        'reason TEXT NOT NULL, checked TEXT NOT NULL, said TEXT);' +
        // F-240-T02: a lander row whose merged PRs started their verify job.
        'CREATE TABLE IF NOT EXISTS queue_verified_landings(landing INTEGER PRIMARY KEY);' +
        // F-260-T03: the hold the queues wait in while GitHub is busy (ms), so a restart of NERV carries it on.
        'CREATE TABLE IF NOT EXISTS queue_busy_hold(id INTEGER PRIMARY KEY CHECK(id = 1), since INTEGER NOT NULL, ' +
        "seen INTEGER NOT NULL, said TEXT CHECK(said IN ('info','important')))",
    );
    if (!db.prepare("SELECT 1 FROM pragma_table_info('queue_controls') WHERE name = 'removed'").get())
      db.exec('ALTER TABLE queue_controls ADD COLUMN removed INTEGER NOT NULL DEFAULT 0');
    this.grants = new QueueGrants(db, base);
  }

  /** F-164-T93: every controlled queue, by number. */
  controls(): QueueControlRow[] {
    return (
      this.db.prepare('SELECT queue, control, since, removed FROM queue_controls ORDER BY queue').all() as {
        queue: number;
        control: QueueControl;
        since: string;
        removed: number;
      }[]
    ).map(({ removed, ...r }) => ({ ...r, ...(removed ? { removed: true as const } : {}) }));
  }

  /** F-164-T93: the queue's control, or null when it runs. */
  control(queue: number): QueueControl | null {
    const r = this.db.prepare('SELECT control FROM queue_controls WHERE queue = ?').get(queue) as
      { control: QueueControl } | undefined;
    return r?.control ?? null;
  }

  /** F-164-T93: Pause or Stop a queue (a Stop is never softened to a Pause), or null to Resume it. */
  setControl(queue: number, control: QueueControl | null, now = new Date()): void {
    checkQueue(queue);
    if (control === null) return void this.db.prepare('DELETE FROM queue_controls WHERE queue = ?').run(queue);
    if (!QUEUE_CONTROLS.includes(control)) throw new Error('A queue control is paused or stopped.');
    this.db
      .prepare(
        'INSERT INTO queue_controls(queue, control, since) VALUES(?, ?, ?) ON CONFLICT(queue) DO UPDATE SET ' +
          "control = excluded.control, since = excluded.since WHERE control = 'paused'",
      )
      .run(queue, control, now.toISOString());
  }

  /**
   * F-185-T43: takes a queue off the River: stopped, and its open steps left to the other queues. They are skipped with
   * no skip mark, so nothing holds them; once it is back it carries those no other queue took. Refused while its job runs.
   */
  remove(queue: number, now = new Date()): void {
    checkQueue(queue);
    if (this.grants.running(queue)) throw new Error(`${queueName(queue)} has a job running: stop it first.`);
    transaction(this.db, () => {
      this.setControl(queue, 'stopped', now);
      this.db.prepare('UPDATE queue_controls SET removed = 1 WHERE queue = ?').run(queue);
      const b = this.current(queue);
      for (const s of b?.steps ?? []) {
        if (s.state !== 'open') continue;
        this.db
          .prepare(
            "UPDATE queue_steps SET state = 'skipped', note = ?, updated = ? WHERE queue = ? AND batch = ? AND step = ?",
          )
          .run(REMOVED_NOTE, now.toISOString(), queue, b!.batch, s.step);
        this.db.prepare('DELETE FROM queue_skip_marks WHERE step = ?').run(s.step);
      }
    });
  }

  /** F-164-T93: Pause all: every queue that is not already controlled is paused, queues added later included. */
  pauseAll(now = new Date()): void {
    transaction(this.db, () => {
      for (let queue = 1; queue <= MAX_QUEUES; queue++) {
        this.db
          .prepare("INSERT OR IGNORE INTO queue_controls(queue, control, since) VALUES(?, 'paused', ?)")
          .run(queue, now.toISOString());
      }
    });
  }

  /** F-164-T93: Resume all: no queue is controlled but the removed ones (F-185-T43); returns the queues that were. */
  resumeAll(): number[] {
    const was = this.controls().flatMap((r) => (r.removed ? [] : [r.queue]));
    this.db.exec('DELETE FROM queue_controls WHERE removed = 0');
    return was;
  }

  /** F-170-T15: marks the queue night, or changes its runner, model or hours. */
  setNight(queue: number, value: unknown): NightQueue {
    checkQueue(queue);
    const n = parseNightQueue(queue, value);
    this.db
      .prepare('INSERT OR REPLACE INTO queue_nights(queue, runner, model, from_time, to_time) VALUES(?, ?, ?, ?, ?)')
      .run(queue, n.runner, n.model, n.from, n.to);
    return n;
  }

  /** F-170-T15: the queue is a day queue again; its drafts go (its batches stay). */
  clearNight(queue: number): void {
    checkQueue(queue);
    this.db.prepare('DELETE FROM queue_drafts WHERE queue = ?').run(queue);
    this.db.prepare('DELETE FROM queue_nights WHERE queue = ?').run(queue);
  }

  /** F-170-T15: the queue's night settings, or null for a day queue. */
  night(queue: number): NightQueue | null {
    const r = this.db
      .prepare('SELECT queue, runner, model, from_time AS "from", to_time AS "to" FROM queue_nights WHERE queue = ?')
      .get(queue) as NightQueue | undefined;
    return r ? { ...r } : null;
  }

  /** F-170-T15: the night queue's drafts, in the order they were added. */
  drafts(queue: number): string[] {
    return (
      this.db.prepare('SELECT step FROM queue_drafts WHERE queue = ? ORDER BY position').all(queue) as {
        step: string;
      }[]
    ).map((r) => r.step);
  }

  /** The open steps of every queue's latest batch, by queue. */
  private openSteps(): Map<number, Set<string>> {
    const out = new Map<number, Set<string>>();
    for (const q of this.batches().keys())
      out.set(
        q,
        new Set(
          this.current(q)!
            .steps.filter((s) => s.state === 'open')
            .map((s) => s.step),
        ),
      );
    return out;
  }

  /**
   * F-170-T15: Run at night: the step joins the night queue's drafts; refused when it is in a queue's open batch or
   * already drafted for a night.
   */
  addDraft(queue: number, step: string): string[] {
    if (!this.night(queue)) throw new Error(`${queueName(queue)} is not a night queue.`);
    if (typeof step !== 'string' || !STEP.test(step))
      throw new Error(`${step} is not a step reference (repository:ID).`);
    for (const [q, open] of this.openSteps())
      if (open.has(step)) throw new Error(`${step} is already in ${queueName(q)}.`);
    const other = this.db.prepare('SELECT queue FROM queue_drafts WHERE step = ?').get(step) as
      { queue: number } | undefined;
    if (other) throw new Error(`${step} is already drafted for night ${queueName(other.queue)}.`);
    this.db
      .prepare(
        'INSERT INTO queue_drafts(queue, step, position) ' +
          'VALUES(?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM queue_drafts WHERE queue = ?))',
      )
      .run(queue, step, queue);
    return this.drafts(queue);
  }

  /** F-170-T15: Remove: the step leaves the night queue's drafts. */
  removeDraft(queue: number, step: string): string[] {
    if (!this.night(queue)) throw new Error(`${queueName(queue)} is not a night queue.`);
    this.db.prepare('DELETE FROM queue_drafts WHERE queue = ? AND step = ?').run(queue, step);
    return this.drafts(queue);
  }

  /** F-260-T03: the GitHub hold: since when, when a queue last waited in it, and at which level it was said. */
  busyHold(): BusyHold | undefined {
    return this.db.prepare('SELECT since, seen, said FROM queue_busy_hold').get() as BusyHold | undefined;
  }

  /** Keeps the hold as it is now; null: it has ended. */
  setBusyHold(hold: BusyHold | null): void {
    if (!hold) this.db.prepare('DELETE FROM queue_busy_hold').run();
    else
      this.db
        .prepare('INSERT OR REPLACE INTO queue_busy_hold(id, since, seen, said) VALUES(1, ?, ?, ?)')
        .run(hold.since, hold.seen, hold.said);
  }

  /** B-441-T02: a night queue with a confirmed batch, in its night now: the owner's allow to hear at night that work stands still. */
  nightCovers(now: Date): boolean {
    const t = now.getTime();
    return this.nightPlans().some((n) => !!n.batch && nightAt(n, t) <= t);
  }

  /** F-170-T15: every night queue with its open batch and its drafts, as the forecast and the calendar read them. */
  nightPlans(): NightPlan[] {
    const rows = this.db.prepare('SELECT queue FROM queue_nights ORDER BY queue').all() as { queue: number }[];
    return rows.map(({ queue }) => {
      const b = this.current(queue);
      const open = b?.steps.filter((s) => s.state === 'open').map((s) => s.step) ?? [];
      return {
        ...this.night(queue)!,
        batch: b && open.length ? { frozen: b.frozen, steps: open } : null,
        drafts: this.drafts(queue),
      };
    });
  }

  /**
   * F-170-T15: Confirm batch: the drafts that fit the next night not yet started (packed by their hours, at most a
   * batch) become the night queue's next batch, frozen like a day queue's; the rest stay drafts for later nights.
   */
  confirmNight(queue: number, nodes: readonly WorkGraphNode[], now = new Date()): QueueBatch {
    const n = this.night(queue);
    if (!n) throw new Error(`${queueName(queue)} is not a night queue.`);
    const drafts = this.drafts(queue);
    if (!drafts.length) throw new Error(`night ${queueName(queue)} has no drafts to confirm.`);
    const node = new Map(nodes.map((x) => [x.id, x]));
    // An open agent step only: one the live index no longer has open, or the owner's, stays a draft and never runs.
    const runnable = drafts.filter((id) => {
      const x = node.get(id);
      return !!x && x.state !== 'done' && !isOwnersStep(x);
    });
    if (!runnable.length) throw new Error(`night ${queueName(queue)} has no open agent step among its drafts.`);
    const first = nightAfter(n, now.getTime());
    const placed = packNights(
      runnable.map((id) => ({ id, hours: stepHours(node.get(id)!) })),
      n,
      first,
    );
    const steps = placed
      .filter((p) => p.night === first)
      .map((p) => p.step)
      .slice(0, BATCH_SIZE);
    return this.freeze(queue, steps, now);
  }

  /** The closing of the queue's latest batch (or of `batch`); null when that batch was frozen before closings. */
  closing(queue: number, batch = this.current(queue)?.batch): QueueClosing | null {
    if (batch === undefined) return null;
    const c = this.db
      .prepare(
        'SELECT batch, sweep, sweep_note AS note, sweep_updated AS updated, report, report_written AS written ' +
          'FROM queue_closings WHERE queue = ? AND batch = ?',
      )
      .get(queue, batch) as QueueClosing | undefined;
    return c ? { ...c, note: hide(c.note), report: hide(c.report) } : null;
  }

  /** The latest batch, once every step is done or skipped; `what` names the sweep or the report in the refusal. */
  private settled(queue: number, what: string): QueueBatch {
    const b = this.current(queue);
    if (!b) throw new Error(`${queueName(queue)} has no batch.`);
    const open = b.steps.filter((s) => s.state === 'open').length;
    if (open) throw new Error(`the ${what} comes after the batch's steps: ${open} are open.`);
    return b;
  }

  /** The closing row of a batch frozen before closings is made when its sweep or report is first written. */
  private ensureClosing(queue: number, batch: number): void {
    this.db.prepare("INSERT OR IGNORE INTO queue_closings(queue, batch, sweep) VALUES(?, ?, 'open')").run(queue, batch);
  }

  /** The closing sweep, after the batch's steps: done names the sweep PRs, skipped says why. */
  sweep(queue: number, state: SweepState, note: string | null, now = new Date()): QueueClosing {
    const b = this.settled(queue, 'sweep');
    if (!SWEEP_STATES.includes(state)) throw new Error('a sweep is open, done or skipped.');
    if (note !== null && (typeof note !== 'string' || note.length > 500))
      throw new Error('A note is up to 500 characters.');
    if (state === 'done' && !note?.trim()) throw new Error('a done sweep names its PRs (--note).');
    if (state === 'skipped' && !note?.trim()) throw new Error('a skipped sweep says why (--note).');
    this.ensureClosing(queue, b.batch);
    this.db
      .prepare('UPDATE queue_closings SET sweep = ?, sweep_note = ?, sweep_updated = ? WHERE queue = ? AND batch = ?')
      .run(state, note?.trim() || null, now.toISOString(), queue, b.batch);
    return this.closing(queue)!;
  }

  /**
   * B-482: the done steps with a PR, of closed batches of the last LATE_SWEEP_DAYS, to sweep again: none settled (close
   * or owner), each last swept (by its batch's closing or a late sweep) at least `waitMs` ago; the longest waiting first.
   */
  lateSweepDue(now: Date, waitMs: number, limit: number): { step: string; pr: number }[] {
    return (
      this.db
        .prepare(
          'SELECT s.step, s.pr, MAX(COALESCE(l.checked, c.sweep_updated)) AS last FROM queue_steps s ' +
            'JOIN queue_closings c ON c.queue = s.queue AND c.batch = s.batch ' +
            'LEFT JOIN queue_late_sweeps l ON l.step = s.step ' +
            "WHERE s.state = 'done' AND s.pr IS NOT NULL AND s.updated >= ? AND c.sweep != 'open' " +
            "AND (l.step IS NULL OR l.verdict = 'wait') GROUP BY s.step HAVING last <= ? ORDER BY last, s.step LIMIT ?",
        )
        .all(
          new Date(now.getTime() - LATE_SWEEP_DAYS * DAY).toISOString(),
          new Date(now.getTime() - waitMs).toISOString(),
          limit,
        ) as { step: string; pr: number }[]
    ).map(({ step, pr }) => ({ step, pr }));
  }

  /** B-482: a late sweep's verdicts, each replacing the step's last; whether the owner was told is kept. */
  recordLate(items: readonly Pick<LateSweep, 'step' | 'pr' | 'verdict' | 'reason'>[], now: Date): void {
    const put = this.db.prepare(
      'INSERT INTO queue_late_sweeps(step, pr, verdict, reason, checked) VALUES(?, ?, ?, ?, ?) ' +
        'ON CONFLICT(step) DO UPDATE SET pr = excluded.pr, verdict = excluded.verdict, reason = excluded.reason, ' +
        'checked = excluded.checked',
    );
    transaction(this.db, () => {
      for (const i of items) {
        if (!LATE_VERDICTS.includes(i.verdict)) throw new Error('a late verdict is close, owner or wait.');
        put.run(i.step, i.pr, i.verdict, i.reason.slice(0, 500), now.toISOString());
      }
    });
  }

  /** B-482: every late sweep verdict, by step. */
  lateSweeps(): LateSweep[] {
    return (
      this.db
        .prepare('SELECT step, pr, verdict, reason, checked, said FROM queue_late_sweeps ORDER BY step')
        .all() as unknown as LateSweep[]
    ).map((r) => ({ ...r, reason: redactOutput(r.reason) }));
  }

  /** B-482: the owner was told about these steps' verdicts. */
  markLateSaid(steps: readonly string[], now: Date): void {
    const mark = this.db.prepare('UPDATE queue_late_sweeps SET said = ? WHERE step = ?');
    transaction(this.db, () => steps.forEach((s) => mark.run(now.toISOString(), s)));
  }

  /** B-544: the digest was not written: these steps count as unsaid again (`now` is what `markLateSaid` marked). */
  unsayLate(steps: readonly string[], now: Date): void {
    const unmark = this.db.prepare('UPDATE queue_late_sweeps SET said = NULL WHERE step = ? AND said = ?');
    transaction(this.db, () => steps.forEach((s) => unmark.run(s, now.toISOString())));
  }

  /** F-240-T02: the lander rows (by id) whose train already started its verify job. */
  verifiedLandings(): Set<number> {
    return new Set(
      (this.db.prepare('SELECT landing FROM queue_verified_landings').all() as { landing: number }[]).map(
        (r) => r.landing,
      ),
    );
  }

  /** F-240-T02: these lander rows started their verify job, so none starts a second. */
  markVerified(landings: readonly number[]): void {
    const put = this.db.prepare('INSERT OR IGNORE INTO queue_verified_landings(landing) VALUES(?)');
    transaction(this.db, () => landings.forEach((l) => put.run(l)));
  }

  /** F-240-T02: the done steps of voidbrain/`repo`'s queue batches whose PR is one of `prs`, by step id. */
  doneStepsOfPrs(repo: string, prs: readonly number[]): string[] {
    const found = new Set<string>();
    const pick = this.db.prepare("SELECT step FROM queue_steps WHERE state = 'done' AND pr = ? AND step LIKE ?");
    for (const pr of prs) for (const r of pick.all(pr, `${repo}:%`) as { step: string }[]) found.add(r.step);
    return [...found].sort();
  }

  /**
   * F-185-T37: NERV's own report of a batch, rewritten with the freeze's outcome under Next batch once the freeze ran
   * (the batch is then no longer the latest). The supervisor passes only a report NERV wrote; cut to the report's size.
   */
  reportNext(queue: number, batch: number, text: string): void {
    this.db
      .prepare('UPDATE queue_closings SET report = ? WHERE queue = ? AND batch = ?')
      .run(text.slice(0, REPORT_MAX), queue, batch);
  }

  /**
   * The batch report, plain text with the four headings; replaced while its batch is the latest. F-185-T17: with the
   * agent hours the batch took and whether the agent's context ran out, which the next batches' budget measures.
   */
  report(queue: number, text: string, now = new Date(), effort?: BatchEffort): QueueClosing {
    const b = this.settled(queue, 'report');
    if (typeof text !== 'string' || !text.trim() || text.length > REPORT_MAX)
      throw new Error(`A report is 1 to ${REPORT_MAX} characters.`);
    if (effort !== undefined) {
      if (typeof effort.hours !== 'number' || !(effort.hours > 0 && effort.hours <= 24))
        throw new Error('The hours done are a number above 0, up to 24.');
      if (typeof effort.contextOut !== 'boolean') throw new Error('Whether the context ran out is true or false.');
    }
    const lower = text.toLowerCase();
    const missing = REPORT_HEADINGS.filter((h) => !lower.includes(h.toLowerCase()));
    if (missing.length) throw new Error(`A report holds ${REPORT_HEADINGS.join(', ')}: missing ${missing.join(', ')}.`);
    this.ensureClosing(queue, b.batch);
    this.db
      .prepare('UPDATE queue_closings SET report = ?, report_written = ? WHERE queue = ? AND batch = ?')
      .run(text, now.toISOString(), queue, b.batch);
    if (effort)
      this.db
        .prepare('INSERT OR REPLACE INTO queue_batch_effort(queue, batch, hours, context_out) VALUES(?, ?, ?, ?)')
        .run(queue, b.batch, effort.hours, effort.contextOut ? 1 : 0);
    return this.closing(queue)!;
  }

  /** F-185-T17: the hours done and the context of a batch's report, or null when its report recorded none. */
  effort(queue: number, batch: number): BatchEffort | null {
    const r = this.db
      .prepare('SELECT hours, context_out FROM queue_batch_effort WHERE queue = ? AND batch = ?')
      .get(queue, batch) as { hours: number; context_out: number } | undefined;
    return r ? { hours: r.hours, contextOut: r.context_out === 1 } : null;
  }

  /**
   * F-185-T17: the queue's batch budget: the median of the hours done in its last batches that ended short of context
   * or finished (every step done or skipped); the default with none.
   */
  budget(queue: number): BatchBudget {
    const rows = this.db
      .prepare(
        'SELECT e.hours, e.context_out, ' +
          "(SELECT count(*) FROM queue_steps s WHERE s.queue = e.queue AND s.batch = e.batch AND s.state = 'open') AS undone " +
          'FROM queue_batch_effort e WHERE e.queue = ? ORDER BY e.batch DESC',
      )
      .all(queue) as { hours: number; context_out: number; undone: number }[];
    return batchBudget(rows.filter((r) => r.context_out === 1 || r.undone === 0).map((r) => r.hours));
  }

  /** The queue's latest batch (or batch `n`), or null before its first. */
  current(queue: number, n?: number): QueueBatch | null {
    const b = (
      n === undefined
        ? this.db
            .prepare('SELECT batch, frozen FROM queue_batches WHERE queue = ? ORDER BY batch DESC LIMIT 1')
            .get(queue)
        : this.db.prepare('SELECT batch, frozen FROM queue_batches WHERE queue = ? AND batch = ?').get(queue, n)
    ) as { batch: number; frozen: string } | undefined;
    if (!b) return null;
    const steps = this.db
      .prepare('SELECT step, state, pr, note, updated FROM queue_steps WHERE queue = ? AND batch = ? ORDER BY position')
      .all(queue, b.batch) as unknown as QueueBatchStep[];
    const note = this.db
      .prepare('SELECT note FROM queue_batch_notes WHERE queue = ? AND batch = ?')
      .get(queue, b.batch) as { note: string } | undefined;
    const briefs = new Map(
      (
        this.db
          .prepare('SELECT step, brief FROM queue_step_briefs WHERE queue = ? AND batch = ?')
          .all(queue, b.batch) as { step: string; brief: string }[]
      ).map((r) => [r.step, r.brief]),
    );
    return {
      queue,
      batch: b.batch,
      frozen: b.frozen,
      ...(note ? { note: redactOutput(note.note) } : {}),
      steps: steps.map((s) => ({
        ...s,
        note: hide(s.note),
        ...(briefs.has(s.step) ? { brief: redactOutput(briefs.get(s.step)!) } : {}),
      })),
    };
  }

  /** Each queue's latest batch, as src/queues.ts reads them. */
  batches(): Map<number, string[]> {
    const queues = this.db.prepare('SELECT DISTINCT queue FROM queue_batches ORDER BY queue').all() as {
      queue: number;
    }[];
    return new Map(queues.map(({ queue }) => [queue, this.current(queue)!.steps.map((s) => s.step)]));
  }

  /** Starts the queue's next batch; refused while its batch has open steps or a step is in another queue's batch. */
  freeze(queue: number, steps: string[], now = new Date(), notes: FreezeNotes = {}): QueueBatch {
    checkQueue(queue);
    if (!steps.length || steps.length > BATCH_SIZE) throw new Error(`A batch holds 1 to ${BATCH_SIZE} steps.`);
    if (new Set(steps).size !== steps.length) throw new Error('A step is in the batch twice.');
    const bad = steps.find((s) => !STEP.test(s));
    if (bad) throw new Error(`${bad} is not a step reference (repository:ID).`);
    // F-185-T07: a newline would forge lines in the batch text agents read back, as a progress note would.
    const note = notes.note?.trim() || null;
    if (note !== null && note.length > 500) throw new Error('A batch note is up to 500 characters.');
    if (note !== null && /[\u0000-\u001f\u007f]/.test(note))
      throw new Error('A batch note is one line, with no control characters.');
    const briefs = Object.entries(notes.briefs ?? {});
    for (const [step, brief] of briefs) {
      if (!steps.includes(step)) throw new Error(`${step} is not in the batch: a brief is for one of its steps.`);
      if (typeof brief !== 'string' || !brief.trim() || brief.length > 200)
        throw new Error('A brief is up to 200 characters, and not empty.');
      if (/[\u0000-\u001f\u007f]/.test(brief)) throw new Error('A brief is one line, with no control characters.');
    }
    const last = this.current(queue);
    if (last?.steps.some((s) => s.state === 'open')) throw new Error(`${queueName(queue)} still has open steps.`);
    this.refuseUnclosed(queue, last);
    for (const [other, list] of this.batches()) {
      if (other === queue) continue;
      const open = new Set(
        this.current(other)!
          .steps.filter((s) => s.state === 'open')
          .map((s) => s.step),
      );
      const taken = steps.find((s) => list.includes(s) && open.has(s));
      if (taken) throw new Error(`${taken} is already in ${queueName(other)}.`);
    }
    const batch = (last?.batch ?? 0) + 1;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO queue_batches(queue, batch, frozen) VALUES(?, ?, ?)')
        .run(queue, batch, now.toISOString());
      const add = this.db.prepare(
        "INSERT INTO queue_steps(queue, batch, position, step, state) VALUES(?, ?, ?, ?, 'open')",
      );
      steps.forEach((step, i) => add.run(queue, batch, i, step));
      if (note !== null)
        this.db.prepare('INSERT INTO queue_batch_notes(queue, batch, note) VALUES(?, ?, ?)').run(queue, batch, note);
      const brief = this.db.prepare('INSERT INTO queue_step_briefs(queue, batch, step, brief) VALUES(?, ?, ?, ?)');
      for (const [step, text] of briefs) brief.run(queue, batch, step, text.trim());
      // F-170-T15: a frozen step is no longer a night draft (Confirm batch, or a queue that froze it by hand).
      const undraft = this.db.prepare('DELETE FROM queue_drafts WHERE step = ?');
      steps.forEach((step) => undraft.run(step));
      // B-435-T04: a frozen batch ends the queue's stuck spell; a later one is said again.
      this.dropStuck(queue);
      this.ensureClosing(queue, batch);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.current(queue)!;
  }

  /** F-185-T05: the one freeze gate. A batch frozen before closings has no row and is not gated. */
  private refuseUnclosed(queue: number, last: QueueBatch | null): void {
    const closing = last && this.closing(queue, last.batch);
    if (closing && (closing.sweep === 'open' || !closing.report))
      throw new Error(
        `batch ${last.batch} is not closed: ${[closing.sweep === 'open' && 'the sweep is open', !closing.report && 'no report'].filter(Boolean).join(' and ')} (the owner may skip the sweep with a reason and write a one-line report).`,
      );
  }

  /**
   * B-441-T09: the answer to `next` while the queue's latest batch still has open steps (null otherwise), from the
   * store alone, so the route can give it before reading the live index. A night queue is refused here too.
   */
  openBatchNext(queue: number): QueueNext | null {
    checkQueue(queue);
    // F-170-T15: a night queue runs only what the owner confirmed (Confirm batch), never a batch planned for it.
    if (this.night(queue))
      throw new Error(`${queueName(queue)} is a night queue: its batch is the drafts the owner confirms.`);
    const last = this.current(queue);
    return last?.steps.some((s) => s.state === 'open')
      ? { frozen: false, batch: last, note: `batch ${last.batch} is open: nothing to freeze.` }
      : null;
  }

  /**
   * F-185-T14: freezes the queue's next batch once its batch is closed, planned from the work graph against the open
   * steps of every other queue's stored batch. Nothing to do while its latest batch is open; an empty plan freezes
   * nothing and says so. F-185-T16: the closed batch's skipped steps go first, in their order, unless the graph no
   * longer lets an agent start them (blocked or parked); a step skipped twice stays out, and the note says why.
   * B-445-T01: a step whose latest skip, in any queue, was marked when it was made stays out (neither carried nor frozen)
   * until something changed for it since (skipMark: its record, a linked PR, a prerequisite), or the owner names it on
   * the run (a first skip) or freezes it by hand.
   * F-185-T22: a step waiting on a prerequisite in `unreleased` (merged, in no published release; its reason by id) is
   * neither carried nor frozen, and the note says why. F-185-T26: the steps the owner named for the queue (its + Queue
   * run's `steps`) go first, in their order. B-445-T02: a step in `shipped` (step to the merged PR or main commit that
   * names it) is frozen with a "verify and close" brief, not as a full coding job. B-445-T05: a step done in any
   * queue's batch (its PR open or not known yet), open in another queue's batch, or named by an open PR (`openPrs`, step
   * to PR number, or an open PR in its record) is left out and the note says where. B-445-T06: the frozen steps are
   * marked as the graph is now, so a skip their job makes before the supervisor looks holds in every queue. B-467: a
   * step in `undoable` (its task file says a job cannot finish it) is neither carried nor frozen, unless the owner names
   * it, and the note says why.
   */
  next(
    queue: number,
    nodes: readonly WorkGraphNode[],
    now = new Date(),
    unreleased: ReadonlyMap<string, string> = new Map(),
    named: readonly string[] = [],
    shipped: ReadonlyMap<string, string> = new Map(),
    openPrs: ReadonlyMap<string, number> = new Map(),
    undoable: ReadonlyMap<string, UndoableNeed> = new Map(),
    verify = false,
    /** B-602: the jobs the queue may still start (jobsLeft); a batch holds no more steps. Null: no limit. */
    limit: number | null = null,
    /** F-223-T11: the steps a live lane holds; a freeze leaves them out. */
    lanes: Iterable<string> = [],
  ): QueueNext {
    const open = this.openBatchNext(queue);
    if (open) return open;
    const last = this.current(queue);
    this.refuseUnclosed(queue, last);
    if (limit !== null && limit < 1) return { frozen: false, batch: last, note: JOBS_USED_UP };
    const size = Math.min(BATCH_SIZE, limit ?? BATCH_SIZE);
    if (verify) {
      const steps = this.verifyPlan(nodes, shipped, openPrs).slice(0, size);
      if (!steps.length)
        return {
          frozen: false,
          batch: last,
          note: 'no implemented step with merged work is left to verify: nothing frozen.',
        };
      const briefs = Object.fromEntries(
        steps.map((s) => [
          s,
          `${VERIFY_BRIEF} ${shipped.get(s)} merged; confirm each acceptance item on main (file:line or a test), close it in a records-only PR, or reopen it with what is missing`,
        ]),
      );
      const batch = this.freeze(queue, steps, now, { briefs });
      return { frozen: true, batch, note: `batch ${batch.batch} frozen: ${steps.length} steps to verify and close.` };
    }
    const { steps, carry, notes, reasons } = this.plan(
      queue,
      last,
      nodes,
      now,
      unreleased,
      named,
      openPrs,
      undoable,
      size,
      lanes,
    );
    const said = notes.length ? ` ${notes.join('; ')}.` : '';
    if (!steps.length) {
      this.stuck(queue, reasons(), now);
      return { frozen: false, batch: last, note: `no step can start now: nothing frozen.${said}` };
    }
    // B-445-T02: a step whose work a merged PR or main commit already names is a short verify-and-close check.
    const briefs = Object.fromEntries(
      steps
        .filter((s) => shipped.has(s))
        .map((s) => [
          s,
          `verify and close: ${shipped.get(s)} names it; confirm every acceptance item is on main; do whatever is not`,
        ]),
    );
    const batch = this.freeze(queue, steps, now, { briefs });
    this.seeOpen(nodes);
    return {
      frozen: true,
      batch,
      note: `batch ${batch.batch} frozen: ${steps.length} steps${carry.length ? `, ${carry.length} carried from batch ${last!.batch}` : ''}.${said}`,
    };
  }

  /**
   * F-252-T01: a verify queue's next steps: implemented steps whose work merged (`shipped`), in Workshop order, up to a
   * batch; none a queue holds open, none a verify queue froze before (its records-only PR may still be open, or its job
   * left it for the owner), none an open PR names, no night draft, and none only the owner can check (an owner step or a
   * night run).
   */
  private verifyPlan(
    nodes: readonly WorkGraphNode[],
    shipped: ReadonlyMap<string, string>,
    openPrs: ReadonlyMap<string, number>,
  ): string[] {
    const taken = new Set(
      (
        this.db
          .prepare(
            "SELECT step FROM queue_steps WHERE state = 'open' UNION SELECT step FROM queue_drafts " +
              'UNION SELECT step FROM queue_step_briefs WHERE brief LIKE ?',
          )
          .all(`${VERIFY_BRIEF}%`) as { step: string }[]
      ).map((r) => r.step),
    );
    return nodes
      .filter(
        (n) =>
          n.kind === 'step' &&
          toVerify(n) &&
          shipped.has(n.id) &&
          !taken.has(n.id) &&
          !openPrs.has(n.id) &&
          !n.prs.some((p) => p.state?.toLowerCase() === 'open') &&
          !isOwnersStep(n) &&
          n.category !== 'night-run',
      )
      .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id))
      .slice(0, BATCH_SIZE)
      .map((n) => n.id);
  }

  /**
   * The steps no freeze may take now, each with why: another queue's batch, done in the week, an open PR, a night's
   * draft, a skip that still holds. For `queue`'s own next batch (its own open and skipped steps follow plan()'s rules),
   * or with no `queue` for a lane (F-223-T08), where every queue counts. Reads only.
   */
  heldSteps(
    nodes: readonly WorkGraphNode[],
    now: Date,
    {
      queue,
      last = null,
      openPrs = new Map(),
      isNamed = () => false,
      lanes = [],
    }: {
      /** F-223-T11: the steps (repo:ID) a live lane holds (`Lanes.held()`). */
      lanes?: Iterable<string>;
      queue?: number;
      last?: QueueBatch | null;
      openPrs?: ReadonlyMap<string, number>;
      /** The owner named the step on the run: a first skip of it no longer holds, and it is in `freed`. */
      isNamed?: (id: string) => boolean;
    } = {},
  ): {
    taken: Set<string>;
    held: Map<string, StuckReason>;
    takenBy: Map<string, string>;
    unchanged: Map<string, string>;
    freed: string[];
  } {
    const taken = new Set<string>();
    // B-435-T04: why each held step is held, for the stuck card.
    const held = new Map<string, StuckReason>();
    // B-445-T05: where a step done, running or in an open PR is, for the freeze note.
    const takenBy = new Map<string, string>();
    // B-435: another queue's current batch holds its open and skipped steps, and a step it skipped in the batch before
    // waits as its note said (its done steps follow the rule below).
    for (const other of this.batches().keys()) {
      if (other === queue) continue;
      const cur = this.current(other)!;
      // A stopped queue holds only its open steps (a freeze refuses those elsewhere); its skips are free.
      const stopped = this.control(other) === 'stopped';
      const hold = (step: string) => {
        taken.add(step);
        if (!held.has(step)) held.set(step, { kind: 'queue', step, queue: other });
      };
      for (const s of cur.steps) if (s.state === 'open' || (s.state === 'skipped' && !stopped)) hold(s.step);
      for (const s of cur.steps)
        if (s.state === 'open') takenBy.set(s.step, `taken by ${queueName(other)} batch ${cur.batch} (open)`);
      if (cur.batch > 1 && !stopped)
        for (const s of this.current(other, cur.batch - 1)?.steps ?? []) if (s.state === 'skipped') hold(s.step);
    }
    // B-435: a step done in a batch with a PR is in that PR: not work again for a week, unless the PR closed without
    // merging (a merged PR makes the step implemented, which awaitsVerification leaves out). The index may not list a
    // queue job's PR yet, so the week bounds the wait. B-445-T05: in any queue, the same one included, and with no PR
    // too: a queue job marks its step done before NERV opens its PR (2026-12-19: one step done ten times).
    const prOf = new Map(nodes.map((n) => [n.id, n.prs]));
    const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    for (const { queue: q, batch, step, pr } of this.db
      .prepare(
        "SELECT queue, batch, step, pr FROM queue_steps WHERE state = 'done' AND updated >= ? ORDER BY updated DESC",
      )
      .all(since) as { queue: number; batch: number; step: string; pr: number | null }[]) {
      if (pr !== null && prOf.get(step)?.some((p) => p.number === pr && p.state === 'closed')) continue;
      taken.add(step);
      if (!held.has(step)) held.set(step, pr === null ? { kind: 'queue', step, queue: q } : { kind: 'pr', step, pr });
      if (!takenBy.has(step))
        takenBy.set(step, `taken by ${queueName(q)} batch ${batch}${pr === null ? ' (done)' : `, PR #${pr}`}`);
    }
    // B-445-T05: a step an open PR names, by its title or branch (`openPrs`) or in its record's PRs.
    for (const n of nodes) {
      const pr = openPrs.get(n.id) ?? (n.prs ?? []).find((p) => p.state?.toLowerCase() === 'open')?.number;
      if (pr === undefined) continue;
      taken.add(n.id);
      if (!held.has(n.id)) held.set(n.id, { kind: 'pr', step: n.id, pr });
      if (!takenBy.has(n.id)) takenBy.set(n.id, `taken: open PR #${pr} names it`);
    }
    // F-223-T11: a step a live lane holds (active, or waiting for the owner's approval) is the lane's to start.
    for (const id of lanes) {
      taken.add(id);
      if (!takenBy.has(id)) takenBy.set(id, 'taken: a lane holds it');
    }
    // F-170-T15: a step drafted for a night waits for the owner's Confirm, never a day queue's batch.
    for (const { step } of this.db.prepare('SELECT step FROM queue_drafts').all() as { step: string }[]) {
      taken.add(step);
      if (!held.has(step)) held.set(step, { kind: 'night', step });
    }
    // B-445-T01: a step whose latest skip, in any queue, still holds stays out; the owner naming it on the run frees a
    // first such skip (a second one in a row with nothing changed waits for a change or a hand freeze).
    const unchanged = new Map<string, string>();
    const freed: string[] = [];
    for (const h of this.heldSkips(new Map(nodes.map((n) => [n.id, n])))) {
      if (h.skips === 1 && isNamed(h.step)) {
        freed.push(h.step);
        continue;
      }
      unchanged.set(h.step, h.note);
      taken.add(h.step);
      // B-445-T06: the queue's own last batch says it below ("not carried").
      if (!takenBy.has(h.step) && !(h.queue === queue && h.batch === last?.batch))
        takenBy.set(h.step, `skipped in ${queueName(h.queue)} batch ${h.batch} (${h.note}), unchanged since`);
      if (!held.has(h.step)) held.set(h.step, { kind: 'skipped', step: h.step, note: h.note, once: true });
    }
    return { taken, held, takenBy, unchanged, freed };
  }

  /**
   * The steps the queue's next freeze takes (named, carried, then fresh), the notes on what it left out, and (B-435-T04)
   * why, when it takes none. Reads only.
   */
  private plan(
    queue: number,
    last: QueueBatch | null,
    nodes: readonly WorkGraphNode[],
    now: Date,
    unreleased: ReadonlyMap<string, string>,
    named: readonly string[],
    openPrs: ReadonlyMap<string, number> = new Map(),
    undoable: ReadonlyMap<string, UndoableNeed> = new Map(),
    size = BATCH_SIZE,
    lanes: Iterable<string> = [],
  ): { steps: string[]; carry: string[]; notes: string[]; reasons: () => StuckReason[] } {
    const node = new Map(nodes.map((n) => [n.id, n]));
    const isNamed = (id: string) => named.some((m) => id === m || id.endsWith(`:${m}`));
    const { taken, held, takenBy, unchanged, freed } = this.heldSteps(nodes, now, {
      queue,
      last,
      openPrs,
      isNamed,
      lanes,
    });
    const carry: string[] = [];
    const notes: string[] = [];
    const earlier = new Set(
      (this.db.prepare('SELECT step FROM queue_steps WHERE queue = ?').all(queue) as { step: string }[]).map(
        (r) => r.step,
      ),
    );
    for (const step of freed) earlier.delete(step);
    // B-445-T09: a step this queue itself did (in the week) is refused when named again, with where it was taken.
    const doneHere = new Map(
      (
        this.db
          .prepare("SELECT batch, step, pr FROM queue_steps WHERE queue = ? AND state = 'done' ORDER BY batch")
          .all(queue) as { batch: number; step: string; pr: number | null }[]
      ).map((r) => [
        r.step,
        `taken by ${queueName(queue)} batch ${r.batch}${r.pr === null ? ' (done)' : `, PR #${r.pr}`}`,
      ]),
    );
    const first = namedSteps(named, nodes, { taken, earlier, doneHere });
    notes.push(...first.skipped);
    // Review of #1800: the named steps fill at most the batch's size and hours (the first always goes); the rest stay
    // named and wait for the next batch, out of this one's Workshop-order picks.
    const ratio = measuredSpeed(nodes, now.getTime()).medianRatio;
    const hoursOf = (id: string) => (node.get(id) ? stepAgentHours(node.get(id)!) : 1) * ratio;
    // F-185-T17: up to the queue's budget, measured from its past batches' reports.
    const budget = this.budget(queue).hours;
    const kept: string[] = [];
    let namedHours = 0;
    for (const id of first.steps) {
      if (kept.length && (kept.length >= size || namedHours + hoursOf(id) > budget + 1e-9)) continue;
      kept.push(id);
      namedHours += hoursOf(id);
    }
    first.steps.forEach((s) => taken.add(s));
    first.steps = kept;
    // B-467: a step its task file says a job cannot finish is neither carried nor frozen; the owner naming it overrides.
    const left = [...undoable.keys()]
      .filter((s) => !taken.has(s))
      .sort(
        (a, b) => (node.get(a)?.placement ?? Infinity) - (node.get(b)?.placement ?? Infinity) || a.localeCompare(b),
      );
    for (const s of left) {
      taken.add(s);
      held.set(s, { kind: 'undoable', step: s, need: undoable.get(s)! });
    }
    notes.push(...left.slice(0, TAKEN_SAID).map((s) => `${s} left out: ${UNDOABLE_WORDS[undoable.get(s)!]}`));
    if (left.length > TAKEN_SAID) notes.push(`${left.length - TAKEN_SAID} more left out that a job cannot finish`);
    const before = last && last.batch > 1 ? this.current(queue, last.batch - 1) : null;
    const waitsRelease = (n: WorkGraphNode) =>
      unreleased.size ? n.dependsOn.find((d) => unreleased.has(d)) : undefined;
    for (const s of last?.steps ?? []) {
      const twice = before?.steps.some((b) => b.step === s.step && b.state === 'skipped');
      if (s.state === 'skipped' && unchanged.has(s.step))
        notes.push(
          twice
            ? `${s.step} skipped twice: ${s.note ?? 'no reason'}`
            : `${s.step} not carried: skipped (${s.note ?? 'no reason'}), unchanged since`,
        );
      if (s.state !== 'skipped' || taken.has(s.step)) continue;
      const n = node.get(s.step);
      if (twice) {
        notes.push(`${s.step} skipped twice: ${s.note ?? 'no reason'}`);
        taken.add(s.step);
        held.set(s.step, { kind: 'skipped', step: s.step, note: s.note ?? '' });
      } else if (!n || n.kind !== 'step' || !agentCanStart(n) || waitsOnPrerequisite(n, node))
        notes.push(`${s.step} not carried: blocked or parked now`);
      // B-331: merged, only its closing left: no more work for a queue (B-323 applies to carried steps too).
      else if (awaitsVerification(n)) notes.push(`${s.step} not carried: awaiting verification`);
      else if (waitsRelease(n)) {
        notes.push(`${s.step} not carried: ${unreleased.get(waitsRelease(n)!)}`);
        taken.add(s.step);
      } else carry.push(s.step);
    }
    carry.forEach((s) => taken.add(s));
    // B-602: the queue's limit leaves room for fewer steps than it would carry: the rest wait for another freeze.
    for (const s of carry.splice(Math.max(0, size - first.steps.length)))
      notes.push(`${s} not carried: the queue's limit leaves no room for it`);
    const lead = [...first.steps, ...carry];
    // B-323: a step awaiting verification (merged, only its closing left) is not work to freeze; the river still shows it.
    const open = nodes.filter((n) => !awaitsVerification(n));
    // F-185-T23: capped by calibrated agent hours (the ratio of actual to estimated hours the forecast measures).
    const carried = lead.reduce((sum, id) => sum + hoursOf(id), 0);
    const fresh =
      lead.length && carried >= budget
        ? []
        : freezeBatch(open, {
            taken,
            size: size - lead.length,
            hours: budget - carried,
            ratio,
            unreleased: new Set(unreleased.keys()),
          });
    // B-445-T05: each step an agent could start but that is taken, with where, in Workshop order (at most TAKEN_SAID).
    const said = open
      .filter((n) => takenBy.has(n.id) && n.kind === 'step' && agentCanStart(n) && !waitsOnPrerequisite(n, node))
      .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id))
      .map((n) => `${n.id} ${takenBy.get(n.id)}`);
    notes.push(...said.slice(0, TAKEN_SAID));
    if (said.length > TAKEN_SAID) notes.push(`${said.length - TAKEN_SAID} more taken`);
    // F-185-T22: each step an agent could start but for an unreleased prerequisite, with the reason.
    for (const n of open)
      if (n.kind === 'step' && agentCanStart(n) && !taken.has(n.id) && waitsRelease(n))
        notes.push(`${n.id} not ready: ${unreleased.get(waitsRelease(n)!)}`);
    return { steps: [...lead, ...fresh], carry, notes, reasons: () => stuckReasons(open, held, waitsRelease) };
  }

  /**
   * B-445-T01: each open batch step's mark as the supervisor last read the graph (refreshed on each pass that reads it),
   * so a skip made where no graph is at hand (the queue job, the CLI) is marked from that latest read.
   */
  seeOpen(nodes: readonly WorkGraphNode[]): void {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const keep = this.db.prepare('INSERT OR REPLACE INTO queue_seen_marks(step, mark) VALUES(?, ?)');
    const open: string[] = [];
    for (const queue of this.batches().keys())
      for (const s of this.current(queue)!.steps) {
        if (s.state !== 'open') continue;
        open.push(s.step);
        const n = byId.get(s.step);
        if (n) keep.run(s.step, skipMark(n, byId));
      }
    // B-449-T04: a mark is read only for a step still open in a current batch. Every other mark is pruned: steps of
    // closed batches and done or skipped steps of an open batch. An open step whose node this read lacks keeps its
    // last mark, so a skip made next is still marked.
    this.db
      .prepare('DELETE FROM queue_seen_marks WHERE step NOT IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(open));
  }

  /**
   * B-445-T01: marks a skip as it is made: from `nodes` when given, else from the supervisor's last view of the step;
   * with neither, the skip is not marked and holds nothing. A skip with the same mark as the step's last one counts as
   * one more in a row.
   */
  private markSkip(step: string, nodes: readonly WorkGraphNode[] | undefined): void {
    const byId = nodes && new Map(nodes.map((n) => [n.id, n]));
    const n = byId?.get(step);
    const mark = n
      ? skipMark(n, byId!)
      : (this.db.prepare('SELECT mark FROM queue_seen_marks WHERE step = ?').get(step) as { mark: string } | undefined)
          ?.mark;
    if (mark === undefined) return void this.db.prepare('DELETE FROM queue_skip_marks WHERE step = ?').run(step);
    const last = this.db.prepare('SELECT mark, skips FROM queue_skip_marks WHERE step = ?').get(step) as
      { mark: string; skips: number } | undefined;
    this.db
      .prepare('INSERT OR REPLACE INTO queue_skip_marks(step, mark, skips) VALUES(?, ?, ?)')
      .run(step, mark, last?.mark === mark ? last.skips + 1 : 1);
  }

  /**
   * B-445-T01: the skips that still hold, in any queue: the step's latest batch row is a skip, marked when it was made,
   * and the step's mark now is the same. The owner frees one by freezing it by hand, or (a first one) by naming it.
   */
  private heldSkips(
    byId: ReadonlyMap<string, WorkGraphNode>,
  ): { step: string; note: string; skips: number; queue: number; batch: number }[] {
    return this.latestSkips().flatMap((r) => {
      const n = byId.get(r.step);
      return n && r.mark === skipMark(n, byId)
        ? [{ step: r.step, note: r.note ?? '', skips: r.skips, queue: r.queue, batch: r.batch }]
        : [];
    });
  }

  /**
   * B-445-T04: each step's latest batch row, in any queue, when it is a skip marked when it was made, with its mark: what
   * the River needs (served as skipMarks) to tell, as heldSkips does, which skips still hold.
   */
  skipMarks(): { step: string; mark: string }[] {
    return this.latestSkips().map((r) => ({ step: r.step, mark: r.mark }));
  }

  private latestSkips(): {
    step: string;
    note: string | null;
    mark: string;
    skips: number;
    queue: number;
    batch: number;
  }[] {
    const rows = this.db
      .prepare(
        'SELECT s.step, s.state, s.note, m.mark, m.skips, s.queue, s.batch FROM queue_steps s ' +
          'JOIN queue_batches b ON b.queue = s.queue AND b.batch = s.batch ' +
          'JOIN queue_skip_marks m ON m.step = s.step ORDER BY b.frozen, s.queue, s.batch',
      )
      .all() as {
      step: string;
      state: string;
      note: string | null;
      mark: string;
      skips: number;
      queue: number;
      batch: number;
    }[];
    const latest = new Map(rows.map((r) => [r.step, r]));
    return [...latest.values()].filter((r) => r.state === 'skipped').map((r) => ({ ...r, note: hide(r.note) }));
  }

  /**
   * B-435-T04: keeps why the queue's freeze found nothing to run. Review of #1884: only the causes count, as a set
   * (stuckCauses): reasons whose causes were all kept already update the row silently (a reorder, one more step on
   * the same prerequisite, a cause that cleared), so a card is never repeated; a cause not kept yet replaces the row,
   * to be said anew.
   */
  private stuck(queue: number, reasons: StuckReason[], now: Date): void {
    const causes = stuckCauses(reasons);
    const row = this.db.prepare('SELECT causes FROM queue_stuck WHERE queue = ?').get(queue) as
      { causes: string } | undefined;
    const kept = new Set(row ? (JSON.parse(row.causes) as string[]) : []);
    if (row && causes.every((c) => kept.has(c)))
      this.db
        .prepare('UPDATE queue_stuck SET reasons = ?, causes = ? WHERE queue = ?')
        .run(JSON.stringify(reasons), JSON.stringify(causes), queue);
    else
      this.db
        .prepare('INSERT OR REPLACE INTO queue_stuck(queue, reasons, causes, since, said) VALUES(?, ?, ?, ?, NULL)')
        .run(queue, JSON.stringify(reasons), JSON.stringify(causes), now.toISOString());
  }

  /**
   * B-435-T04 (review of #1884): the queue's kept stuck reasons as they stand now, so a card held through quiet hours
   * is true when said: null, and the row dropped, when the queue moved on, is a night queue, has an unclosed batch, or
   * its next freeze would take a step now; else the reasons now, kept silently. An unreleased prerequisite or an open
   * PR cannot be read here: one kept still holds; so does (B-467) a step kept as one a job cannot finish.
   */
  stuckNow(
    queue: number,
    nodes: readonly WorkGraphNode[],
    now: Date,
    named: readonly string[] = [],
  ): StuckReason[] | null {
    const row = this.db.prepare('SELECT reasons FROM queue_stuck WHERE queue = ?').get(queue) as
      { reasons: string } | undefined;
    if (!row) return null;
    const drop = () => {
      this.dropStuck(queue);
      return null;
    };
    const last = this.current(queue);
    if (this.night(queue) || last?.steps.some((s) => s.state === 'open')) return drop();
    try {
      this.refuseUnclosed(queue, last);
    } catch {
      return drop();
    }
    const unreleased = new Map(
      (JSON.parse(row.reasons) as StuckReason[]).flatMap((r) =>
        r.kind === 'release' ? [[r.on, `${r.on} unreleased`] as const] : [],
      ),
    );
    // B-445-T05: nor the open PRs: one kept still holds, unless the graph shows it closed.
    const closed = (step: string, pr: number) =>
      nodes.some(
        (n) => n.id === step && (n.prs ?? []).some((p) => p.number === pr && p.state?.toLowerCase() === 'closed'),
      );
    const openPrs = new Map(
      (JSON.parse(row.reasons) as StuckReason[]).flatMap((r) =>
        r.kind === 'pr' && !closed(r.step, r.pr) ? [[r.step, r.pr] as const] : [],
      ),
    );
    const undoable = new Map(
      (JSON.parse(row.reasons) as StuckReason[]).flatMap((r) =>
        r.kind === 'undoable' ? [[r.step, r.need] as const] : [],
      ),
    );
    const plan = this.plan(queue, last, nodes, now, unreleased, named, openPrs, undoable);
    if (plan.steps.length) return drop();
    const reasons = plan.reasons();
    this.db
      .prepare('UPDATE queue_stuck SET reasons = ?, causes = ? WHERE queue = ?')
      .run(JSON.stringify(reasons), JSON.stringify(stuckCauses(reasons)), queue);
    return reasons;
  }

  /** B-441-T01: why the queue's last freeze found nothing to run, as kept; none when it is in no stuck spell. */
  keptStuck(queue: number): StuckReason[] {
    const row = this.db.prepare('SELECT reasons FROM queue_stuck WHERE queue = ?').get(queue) as
      { reasons: string } | undefined;
    return row ? (JSON.parse(row.reasons) as StuckReason[]).map(hideStuckReason) : [];
  }

  /** B-435-T04: forgets the queue's stuck spell, said or not. */
  dropStuck(queue: number): void {
    this.db.prepare('DELETE FROM queue_stuck WHERE queue = ?').run(queue);
  }

  /** B-441-T02: whether any queue is in a stuck spell, said or not (its card names the cause, not the idle notice). */
  anyStuck(): boolean {
    return this.db.prepare('SELECT 1 FROM queue_stuck LIMIT 1').get() !== undefined;
  }

  /** B-435-T04: the stuck queues whose card has not gone out yet, by number. */
  unsaidStuck(): QueueStuck[] {
    return (
      this.db
        .prepare('SELECT queue, reasons, since, said FROM queue_stuck WHERE said IS NULL ORDER BY queue')
        .all() as {
        queue: number;
        reasons: string;
        since: string;
        said: string | null;
      }[]
    ).map((r) => ({
      queue: r.queue,
      reasons: (JSON.parse(r.reasons) as StuckReason[]).map(hideStuckReason),
      since: r.since,
      said: r.said,
    }));
  }

  /** B-435-T04: the queue's stuck card went out. */
  markStuckSaid(queue: number, now: Date): void {
    this.db.prepare('UPDATE queue_stuck SET said = ? WHERE queue = ? AND said IS NULL').run(now.toISOString(), queue);
  }

  /** B-544: the card was not written: it counts as unsaid again (`now` is what `markStuckSaid` marked). */
  unsayStuck(queue: number, now: Date): void {
    this.db.prepare('UPDATE queue_stuck SET said = NULL WHERE queue = ? AND said = ?').run(queue, now.toISOString());
  }

  /** B-368-T02: an agent outside NERV's runner starts (or moves on to) a step of the queue's batch. */
  start(queue: number, step: string, runner: string, now = new Date()): QueueAgent {
    const b = this.current(queue);
    if (!b) throw new Error(`${queueName(queue)} has no batch.`);
    if (!b.steps.some((s) => s.step === step)) throw new Error(`${step} is not in ${queueName(queue)}'s batch.`);
    if (!RUNNERS.includes(runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
    this.db
      .prepare(
        'INSERT OR REPLACE INTO queue_agents(queue, batch, runner, step, since, ended) VALUES(?, ?, ?, ?, ?, NULL)',
      )
      .run(queue, b.batch, runner, step, now.toISOString());
    return this.agent(queue, b.batch)!;
  }

  /** B-368-T02: the agent ends; the batch keeps its runner, so the queue head still names who ran it. */
  end(queue: number, now = new Date()): QueueAgent | null {
    const b = this.current(queue);
    if (!b) throw new Error(`${queueName(queue)} has no batch.`);
    this.db
      .prepare('UPDATE queue_agents SET ended = ? WHERE queue = ? AND batch = ? AND ended IS NULL')
      .run(now.toISOString(), queue, b.batch);
    return this.agent(queue, b.batch);
  }

  /** B-368-T02: the agent of the queue's batch, or null when none said it runs it. */
  agent(queue: number, batch: number): QueueAgent | null {
    const a = this.db
      .prepare('SELECT runner, step, since, ended FROM queue_agents WHERE queue = ? AND batch = ?')
      .get(queue, batch) as QueueAgent | undefined;
    return a ? { ...a } : null;
  }

  /** F-185-T14: each queue's latest batch with its closing and the closing of the batch before, as the service serves them. */
  served(): ServedQueueBatch[] {
    return [...this.batches().keys()].map((n) => {
      const b = this.current(n)!;
      const before = b.batch > 1 ? this.current(n, b.batch - 1) : null;
      const skipped = new Map(before?.steps.filter((s) => s.state === 'skipped').map((s) => [s.step, s.note]) ?? []);
      return {
        ...b,
        agent: this.agent(n, b.batch),
        closing: this.closing(n, b.batch),
        previous: before ? this.closing(n, before.batch) : null,
        carried: b.steps
          .filter((s) => skipped.has(s.step))
          .map((s) => ({ step: s.step, from: before!.batch, reason: skipped.get(s.step) ?? null })),
        budget: this.budget(n),
      };
    });
  }

  /**
   * F-185-T19: the steps a queue skipped in two batches in a row (the freeze leaves them out, QueueStore.next), with
   * the later skip's reason, until a later batch of that queue takes the step again: they wait on the owner.
   */
  skippedTwice(): { queue: number; batch: number; step: string; reason: string | null }[] {
    return (
      this.db
        .prepare(
          'SELECT s.queue, s.batch, s.step, s.note AS reason FROM queue_steps s ' +
            'JOIN queue_steps p ON p.queue = s.queue AND p.batch = s.batch - 1 AND p.step = s.step ' +
            "WHERE s.state = 'skipped' AND p.state = 'skipped' AND NOT EXISTS (SELECT 1 FROM queue_steps l " +
            'WHERE l.queue = s.queue AND l.batch > s.batch AND l.step = s.step) ORDER BY s.queue, s.batch, s.position',
        )
        .all() as { queue: number; batch: number; step: string; reason: string | null }[]
    ).map((r) => ({ ...r, reason: hide(r.reason) }));
  }

  /**
   * B-511-T01: a queue job's PR, opened by NERV after the job marked its step, names that step; a step that already
   * names a PR keeps it, and a job id no queue job has changes nothing.
   */
  jobPr(jobId: string, pr: number): void {
    this.db
      .prepare(
        'UPDATE queue_steps SET pr = ? WHERE pr IS NULL AND (queue, batch, step) IN ' +
          '(SELECT queue, batch, step FROM queue_jobs WHERE job_id = ?)',
      )
      .run(pr, jobId);
  }

  /**
   * F-181-T31: the batches before each queue's latest that ended in the last `days` days, oldest first: the River draws
   * them in its past, each under the train that carried its PRs.
   */
  past(now = new Date(), days = 1): PastQueueBatch[] {
    const rows = this.db
      .prepare(
        "SELECT b.queue, b.batch, max(b.frozen, coalesce(max(s.updated), ''), coalesce(c.sweep_updated, ''), " +
          "coalesce(c.report_written, '')) AS ended FROM queue_batches b " +
          'LEFT JOIN queue_steps s ON s.queue = b.queue AND s.batch = b.batch ' +
          'LEFT JOIN queue_closings c ON c.queue = b.queue AND c.batch = b.batch ' +
          'WHERE b.batch < (SELECT max(batch) FROM queue_batches l WHERE l.queue = b.queue) ' +
          'GROUP BY b.queue, b.batch',
      )
      .all() as { queue: number; batch: number; ended: string }[];
    const since = new Date(now.getTime() - days * DAY).toISOString();
    return rows
      .filter((r) => r.ended >= since && r.ended <= now.toISOString())
      .sort((a, b) => a.ended.localeCompare(b.ended) || a.queue - b.queue)
      .map((r) => ({ ...this.current(r.queue, r.batch)!, ended: r.ended }));
  }

  /**
   * B-283-T02: the average number of queues that ran a day over the last `days` days: a queue ran on a day it froze a
   * batch or moved a step; a day counts at least one (someone landed its hours); days before the history from the file.
   */
  queuesRan(now = new Date(), days = 14): number {
    const rows = this.db
      .prepare(
        'SELECT queue, substr(frozen, 1, 10) AS day FROM queue_batches UNION ' +
          'SELECT queue, substr(updated, 1, 10) FROM queue_steps WHERE updated IS NOT NULL',
      )
      .all() as { queue: number; day: string }[];
    const ran = new Map<string, Set<number>>();
    for (const r of rows) ran.set(r.day, (ran.get(r.day) ?? new Set()).add(r.queue));
    const first = [...ran.keys()].sort()[0];
    let sum = 0;
    for (let i = 0; i < days; i++) {
      const day = new Date(now.getTime() - i * DAY).toISOString().slice(0, 10);
      const count = first && day >= first ? (ran.get(day)?.size ?? 0) : (QUEUES_BEFORE_HISTORY[day] ?? 1);
      sum += Math.max(1, count);
    }
    return Math.round((sum / days) * 10) / 10;
  }

  /** An agent's progress on a step of the queue's batch: done (with its PR), skipped (with why), or open again. */
  progress(
    queue: number,
    step: string,
    { state, pr = null, note = null }: { state: QueueStepState; pr?: number | null; note?: string | null },
    now = new Date(),
    /** B-445-T01: the work graph, when the caller has it, to mark a skip from. */
    nodes?: readonly WorkGraphNode[],
  ): QueueBatch {
    const b = this.current(queue);
    if (!b) throw new Error(`${queueName(queue)} has no batch.`);
    if (!b.steps.some((s) => s.step === step)) throw new Error(`${step} is not in ${queueName(queue)}'s batch.`);
    if (!QUEUE_STEP_STATES.includes(state)) throw new Error('state is open, done or skipped.');
    if (pr !== null && (!Number.isSafeInteger(pr) || pr < 1)) throw new Error('pr is a positive whole number.');
    if (note !== null && (typeof note !== 'string' || note.length > 500))
      throw new Error('A note is up to 500 characters.');
    // F-185-T08: a newline would forge lines in the batch text other agents read back.
    if (note !== null && /[\u0000-\u001f\u007f]/.test(note))
      throw new Error('A note is one line, with no control characters.');
    if (state === 'skipped' && !note?.trim()) throw new Error('a skipped step says why (--note).');
    this.db
      .prepare(
        'UPDATE queue_steps SET state = ?, pr = ?, note = ?, updated = ? WHERE queue = ? AND batch = ? AND step = ?',
      )
      .run(state, pr, note?.trim() || null, now.toISOString(), queue, b.batch, step);
    if (state === 'skipped') this.markSkip(step, nodes);
    return this.current(queue)!;
  }
}

/**
 * F-185-T11: the wait before the batch's next open step, from the open PR count of that step's repository; null when
 * the queue may take it or nothing is open.
 */
export function batchPrWait(
  b: QueueBatch | null,
  count: (repo: string) => OpenPrCount,
  limit = OPEN_PR_LIMIT,
): PrWait | null {
  const next = b?.steps.find((s) => s.state === 'open');
  if (!next) return null;
  const repo = next.step.slice(0, next.step.indexOf(':'));
  return prWait(repo, count(repo), limit);
}

/** The batch as the queue file showed it: one line per step, [x] done with its PR, [skipped] with why; then its closing. */
export function queueBatchText(
  b: QueueBatch | null,
  queue: number,
  wait: PrWait | null = null,
  closing: QueueClosing | null = null,
  agent: QueueAgent | null = null,
): string {
  if (!b) return `${queueName(queue)} has no batch.`;
  const mark = { open: '[ ]', done: '[x]', skipped: '[skipped]' } as const;
  const waiting = !wait
    ? []
    : wait.open === null
      ? [
          `Waiting: the open PRs of ${wait.repo} cannot be counted (${wait.why}): the queue takes no new step until they can.`,
        ]
      : wait.draftCap !== undefined
        ? [
            `Waiting: ${wait.repo} has ${wait.drafts} draft PRs (cap ${wait.draftCap}): fix or close some; the queue takes no new step until fewer than ${wait.draftCap} are open.`,
          ]
        : [
            `Waiting: merging catches up. ${wait.repo} has ${wait.open} ready PRs (limit ${wait.limit}): the queue takes no new step and resumes at ${wait.limit} or fewer.`,
          ];
  return [
    `${queueName(queue)}, batch ${b.batch}: ${b.steps.length} steps, frozen ${b.frozen}`,
    // F-185-T07: the freeze's batch note and each step's brief.
    ...(b.note ? [`Note: ${b.note}`] : []),
    ...waiting,
    // B-368-T02: the agent outside NERV's runner on this batch.
    ...(agent
      ? [`Agent: ${agent.runner} on ${agent.step} since ${agent.since}${agent.ended ? `, ended ${agent.ended}` : ''}`]
      : []),
    // F-185-T09: the instructions step opens the batch, before its first step.
    `0. Instructions: read \`nerv queue ${queue} brief\` before step 1`,
    ...b.steps.map(
      (s, i) =>
        `${i + 1}. ${mark[s.state]} ${s.step}${s.pr ? ` · #${s.pr}` : ''}${s.note ? ` · ${s.note}` : ''}${s.brief ? ` · brief: ${s.brief}` : ''}`,
    ),
    // F-185-T05: the closing after the steps; the report's first line once written.
    ...(closing
      ? [
          `Closing sweep: ${closing.sweep}${closing.note ? ` · ${closing.note}` : ''}`,
          `Report: ${closing.report ? closing.report.trim().split('\n')[0] : 'not written'}`,
          // F-185-T14: a closed latest batch has no next one yet (the service was down, or nothing could start).
          ...(closing.sweep !== 'open' && closing.report ? [`Next batch not frozen: nerv queue ${queue} next`] : []),
        ]
      : []),
  ].join('\n');
}

/**
 * B-435-T04: why nothing was frozen, for each step an agent could start but for NERV's own rules (held, in a PR, a
 * prerequisite still open, an unreleased one), in Workshop order; with none, the steps that only wait on one open
 * prerequisite (locked, no block on their chain, not the owner's: review of #1884, so "it can start once that step is
 * done" holds); with none of those either, `none`. At most STUCK_REASONS.
 */
function stuckReasons(
  nodes: readonly WorkGraphNode[],
  held: ReadonlyMap<string, StuckReason>,
  waitsRelease: (n: WorkGraphNode) => string | undefined,
): StuckReason[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const order = (a: WorkGraphNode, b: WorkGraphNode) =>
    (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);
  const steps = nodes.filter((n) => n.kind === 'step' && n.state !== 'done').sort(order);
  const why = (n: WorkGraphNode): StuckReason | undefined => {
    const h = held.get(n.id);
    if (h) return h;
    const on = waitsOnPrerequisite(n, byId);
    if (on) return { kind: 'prerequisite', step: n.id, on };
    const release = waitsRelease(n);
    return release ? { kind: 'release', step: n.id, on: release } : undefined;
  };
  let reasons = steps.filter(agentCanStart).flatMap((n) => why(n) ?? []);
  if (!reasons.length)
    reasons = steps
      .filter((n) => n.state === 'locked' && n.block === null && !isOwnersStep(n))
      .flatMap((n) => {
        const on = openPrerequisites(n, byId);
        return on.length === 1 ? [{ kind: 'prerequisite' as const, step: n.id, on: on[0]! }] : [];
      });
  return reasons.length ? reasons.slice(0, STUCK_REASONS) : [{ kind: 'none' }];
}

/** B-435-T04 (review of #1884): the causes of stuck reasons, a sorted set: steps and their order do not count. */
function stuckCauses(reasons: readonly StuckReason[]): string[] {
  const key = (r: StuckReason) =>
    r.kind === 'prerequisite'
      ? `prerequisite:${r.on}`
      : r.kind === 'queue'
        ? `queue:${r.queue}`
        : r.kind === 'pr'
          ? `pr:${r.pr}`
          : r.kind === 'release'
            ? `release:${r.on}`
            : r.kind === 'skipped' || r.kind === 'undoable'
              ? `${r.kind}:${r.step}`
              : r.kind;
  return [...new Set(reasons.map(key))].sort();
}
