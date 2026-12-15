/**
 * F-185-T01 (docs/decisions/workshop-v2.md, 5c): each queue's closed batch, kept in NERV's SQLite (operational state,
 * not git), so agents read their batch and write their progress back instead of editing a queue file. Which steps a
 * batch holds comes from src/queues.ts; this module only keeps them. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { agentCanStart, type WorkGraphNode } from './live-index.ts';
import {
  BATCH_HOURS,
  BATCH_SIZE,
  awaitsVerification,
  stepAgentHours,
  freezeBatch,
  OPEN_PR_LIMIT,
  prWait,
  type OpenPrCount,
  type PrWait,
} from './queues.ts';
import { RUNNERS, type Runner } from './queue-runs.ts';
import { parseNight, type NightBatch, type NightQueue } from './night-queues.ts';
import { measuredSpeed } from './forecast.ts';
import { QueueGrants } from './queue-grants.ts';

export const QUEUE_STEP_STATES = ['open', 'done', 'skipped'] as const;
export type QueueStepState = (typeof QUEUE_STEP_STATES)[number];

export interface QueueBatchStep {
  step: string;
  state: QueueStepState;
  pr: number | null;
  note: string | null;
  updated: string | null;
}

export interface QueueBatch {
  queue: number;
  batch: number;
  frozen: string;
  steps: QueueBatchStep[];
}

export const SWEEP_STATES = ['open', 'done', 'skipped'] as const;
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
}

/** F-185-T14: what `next` did: the batch it froze, or why it froze nothing (`batch` is then the latest). */
export interface QueueNext {
  frozen: boolean;
  batch: QueueBatch | null;
  note: string;
}

/** The headings a batch report holds (docs/design/F-185-T05.md); `nerv queue N report --template` prints them. */
export const REPORT_HEADINGS = ['Landed', 'Failed', 'Waiting on the owner', 'Next batch'] as const;
const REPORT_MAX = 8000;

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

function checkQueue(queue: number): void {
  if (!Number.isInteger(queue) || queue < 1 || queue > MAX_QUEUES)
    throw new Error(`A queue is a whole number from 1 to ${MAX_QUEUES}.`);
}

export class QueueStore {
  private readonly db: DatabaseSync;
  /** F-185-T04: the owner's start cards and the coding jobs started under them (tables created when missing). */
  readonly grants: QueueGrants;
  constructor(db: DatabaseSync) {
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
        // F-170-T15: a queue marked night, with its runner, model and hours; and its next batch while a draft.
        'CREATE TABLE IF NOT EXISTS queue_nights(queue INTEGER PRIMARY KEY, runner TEXT NOT NULL, model TEXT NOT NULL, ' +
        'start TEXT NOT NULL, end TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS queue_drafts(queue INTEGER NOT NULL, position INTEGER NOT NULL, step TEXT NOT NULL, ' +
        'PRIMARY KEY(queue, step))',
    );
    this.grants = new QueueGrants(db);
  }

  /** F-170-T15: the queues marked night, by number. */
  nights(): NightQueue[] {
    return (
      this.db
        .prepare('SELECT queue, runner, model, start AS "from", end AS "to" FROM queue_nights ORDER BY queue')
        .all() as unknown as NightQueue[]
    ).map((q) => ({ ...q }));
  }

  /** F-170-T15: marks the queue night with its runner, model and hours; null makes it a day queue and drops its draft. */
  setNight(queue: number, value: unknown): NightQueue | null {
    checkQueue(queue);
    if (value === null) {
      this.db.prepare('DELETE FROM queue_drafts WHERE queue = ?').run(queue);
      this.db.prepare('DELETE FROM queue_nights WHERE queue = ?').run(queue);
      return null;
    }
    const q = parseNight(queue, value);
    this.db
      .prepare('INSERT OR REPLACE INTO queue_nights(queue, runner, model, start, end) VALUES(?, ?, ?, ?, ?)')
      .run(queue, q.runner, q.model, q.from, q.to);
    return q;
  }

  /** F-170-T15: the night queue's draft, the steps of its next batch in order. */
  draft(queue: number): string[] {
    return (
      this.db.prepare('SELECT step FROM queue_drafts WHERE queue = ? ORDER BY position').all(queue) as {
        step: string;
      }[]
    ).map((r) => r.step);
  }

  /** F-170-T15: each night queue with its open batch steps and its draft, as the calendar and the river read them. */
  nightBatches(): NightBatch[] {
    return this.nights().map((q) => ({
      ...q,
      steps: (this.current(q.queue)?.steps ?? []).filter((s) => s.state === 'open').map((s) => s.step),
      draft: this.draft(q.queue),
    }));
  }

  /** The steps open in a batch or in a night draft of any queue but `except`. */
  private takenElsewhere(except: number): Set<string> {
    const taken = new Set<string>();
    for (const other of this.batches().keys())
      if (other !== except) for (const s of this.current(other)!.steps) if (s.state === 'open') taken.add(s.step);
    for (const { step } of this.db.prepare('SELECT step FROM queue_drafts WHERE queue != ?').all(except) as {
      step: string;
    }[])
      taken.add(step);
    return taken;
  }

  /** F-170-T15: Run at night: the step joins the night queue's draft, last; refused when another queue has it. */
  addDraft(queue: number, step: string): string[] {
    checkQueue(queue);
    if (!this.nights().some((q) => q.queue === queue)) throw new Error(`queue ${queue} is not a night queue.`);
    if (typeof step !== 'string' || !STEP.test(step))
      throw new Error(`${step} is not a step reference (repository:ID).`);
    const draft = this.draft(queue);
    if (draft.includes(step)) return draft;
    if (this.takenElsewhere(queue).has(step)) throw new Error(`${step} is already in another queue.`);
    if (this.current(queue)?.steps.some((s) => s.step === step && s.state === 'open'))
      throw new Error(`${step} is already in queue ${queue}'s batch.`);
    if (draft.length >= BATCH_SIZE) throw new Error(`A batch holds 1 to ${BATCH_SIZE} steps.`);
    this.db
      .prepare(
        'INSERT INTO queue_drafts(queue, position, step) ' +
          'SELECT ?, coalesce(max(position) + 1, 0), ? FROM queue_drafts WHERE queue = ?',
      )
      .run(queue, step, queue);
    return this.draft(queue);
  }

  /** F-170-T15: Remove (Not at night): the step leaves the night queue's draft. */
  removeDraft(queue: number, step: string): string[] {
    checkQueue(queue);
    this.db.prepare('DELETE FROM queue_drafts WHERE queue = ? AND step = ?').run(queue, step);
    return this.draft(queue);
  }

  /** F-170-T15: Confirm batch: the night queue's draft becomes its next batch, frozen like a day queue's. */
  confirm(queue: number, now = new Date()): QueueBatch {
    checkQueue(queue);
    if (!this.nights().some((q) => q.queue === queue)) throw new Error(`queue ${queue} is not a night queue.`);
    const draft = this.draft(queue);
    if (!draft.length) throw new Error(`queue ${queue} has no draft to confirm.`);
    const batch = this.freeze(queue, draft, now);
    this.db.prepare('DELETE FROM queue_drafts WHERE queue = ?').run(queue);
    return batch;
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
    return c ? { ...c } : null;
  }

  /** The latest batch, once every step is done or skipped; `what` names the sweep or the report in the refusal. */
  private settled(queue: number, what: string): QueueBatch {
    const b = this.current(queue);
    if (!b) throw new Error(`queue ${queue} has no batch.`);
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

  /** The batch report, plain text with the four headings; replaced while its batch is the latest. */
  report(queue: number, text: string, now = new Date()): QueueClosing {
    const b = this.settled(queue, 'report');
    if (typeof text !== 'string' || !text.trim() || text.length > REPORT_MAX)
      throw new Error(`A report is 1 to ${REPORT_MAX} characters.`);
    const lower = text.toLowerCase();
    const missing = REPORT_HEADINGS.filter((h) => !lower.includes(h.toLowerCase()));
    if (missing.length) throw new Error(`A report holds ${REPORT_HEADINGS.join(', ')}: missing ${missing.join(', ')}.`);
    this.ensureClosing(queue, b.batch);
    this.db
      .prepare('UPDATE queue_closings SET report = ?, report_written = ? WHERE queue = ? AND batch = ?')
      .run(text, now.toISOString(), queue, b.batch);
    return this.closing(queue)!;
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
    return { queue, batch: b.batch, frozen: b.frozen, steps: steps.map((s) => ({ ...s })) };
  }

  /** Each queue's latest batch, as src/queues.ts reads them. */
  batches(): Map<number, string[]> {
    const queues = this.db.prepare('SELECT DISTINCT queue FROM queue_batches ORDER BY queue').all() as {
      queue: number;
    }[];
    return new Map(queues.map(({ queue }) => [queue, this.current(queue)!.steps.map((s) => s.step)]));
  }

  /** Starts the queue's next batch; refused while its batch has open steps or a step is in another queue's batch. */
  freeze(queue: number, steps: string[], now = new Date()): QueueBatch {
    checkQueue(queue);
    if (!steps.length || steps.length > BATCH_SIZE) throw new Error(`A batch holds 1 to ${BATCH_SIZE} steps.`);
    if (new Set(steps).size !== steps.length) throw new Error('A step is in the batch twice.');
    const bad = steps.find((s) => !STEP.test(s));
    if (bad) throw new Error(`${bad} is not a step reference (repository:ID).`);
    const last = this.current(queue);
    if (last?.steps.some((s) => s.state === 'open')) throw new Error(`queue ${queue} still has open steps.`);
    this.refuseUnclosed(queue, last);
    for (const [other, list] of this.batches()) {
      if (other === queue) continue;
      const open = new Set(
        this.current(other)!
          .steps.filter((s) => s.state === 'open')
          .map((s) => s.step),
      );
      const taken = steps.find((s) => list.includes(s) && open.has(s));
      if (taken) throw new Error(`${taken} is already in queue ${other}.`);
    }
    // F-170-T15: a step in another night queue's draft is that queue's.
    const drafted = this.db.prepare('SELECT queue FROM queue_drafts WHERE queue != ? AND step = ?');
    for (const step of steps) {
      const d = drafted.get(queue, step) as { queue: number } | undefined;
      if (d) throw new Error(`${step} is already in queue ${d.queue}'s night draft.`);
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
   * F-185-T14: freezes the queue's next batch once its batch is closed, planned from the work graph against the open
   * steps of every other queue's stored batch. Nothing to do while its latest batch is open; an empty plan freezes
   * nothing and says so. F-185-T16: the closed batch's skipped steps go first, in their order, unless the graph no
   * longer lets an agent start them (blocked or parked); a step skipped twice stays out, and the note says why.
   */
  next(queue: number, nodes: readonly WorkGraphNode[], now = new Date()): QueueNext {
    checkQueue(queue);
    const last = this.current(queue);
    if (last?.steps.some((s) => s.state === 'open'))
      return { frozen: false, batch: last, note: `batch ${last.batch} is open: nothing to freeze.` };
    this.refuseUnclosed(queue, last);
    // F-170-T15: a night queue's next batch is the owner's draft, frozen by Confirm batch, never planned here.
    if (this.nights().some((q) => q.queue === queue))
      return { frozen: false, batch: last, note: `queue ${queue} runs at night: Confirm batch freezes its draft.` };
    const taken = this.takenElsewhere(queue);
    const carry: string[] = [];
    const notes: string[] = [];
    const before = last && last.batch > 1 ? this.current(queue, last.batch - 1) : null;
    const node = new Map(nodes.map((n) => [n.id, n]));
    for (const s of last?.steps ?? []) {
      if (s.state !== 'skipped' || taken.has(s.step)) continue;
      const n = node.get(s.step);
      if (before?.steps.some((b) => b.step === s.step && b.state === 'skipped')) {
        notes.push(`${s.step} skipped twice: ${s.note ?? 'no reason'}`);
        taken.add(s.step);
      } else if (!n || n.kind !== 'step' || !agentCanStart(n))
        notes.push(`${s.step} not carried: blocked or parked now`);
      // B-331: merged, only its closing left: no more work for a queue (B-323 applies to carried steps too).
      else if (awaitsVerification(n)) notes.push(`${s.step} not carried: awaiting verification`);
      else carry.push(s.step);
    }
    carry.forEach((s) => taken.add(s));
    // B-323: a step awaiting verification (merged, only its closing left) is not work to freeze; the river still shows it.
    const open = nodes.filter((n) => !awaitsVerification(n));
    // F-185-T23: capped by calibrated agent hours (the ratio of actual to estimated hours the forecast measures).
    const ratio = measuredSpeed(nodes, now.getTime()).medianRatio;
    const carried = carry.reduce((sum, id) => sum + (node.get(id) ? stepAgentHours(node.get(id)!) : 1) * ratio, 0);
    const fresh =
      carry.length && carried >= BATCH_HOURS
        ? []
        : freezeBatch(open, { taken, size: BATCH_SIZE - carry.length, hours: BATCH_HOURS - carried, ratio });
    const steps = [...carry, ...fresh];
    const said = notes.length ? ` ${notes.join('; ')}.` : '';
    if (!steps.length) return { frozen: false, batch: last, note: `no step can start now: nothing frozen.${said}` };
    const batch = this.freeze(queue, steps, now);
    return {
      frozen: true,
      batch,
      note: `batch ${batch.batch} frozen: ${steps.length} steps${carry.length ? `, ${carry.length} carried from batch ${last!.batch}` : ''}.${said}`,
    };
  }

  /** B-368-T02: an agent outside NERV's runner starts (or moves on to) a step of the queue's batch. */
  start(queue: number, step: string, runner: string, now = new Date()): QueueAgent {
    const b = this.current(queue);
    if (!b) throw new Error(`queue ${queue} has no batch.`);
    if (!b.steps.some((s) => s.step === step)) throw new Error(`${step} is not in queue ${queue}'s batch.`);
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
    if (!b) throw new Error(`queue ${queue} has no batch.`);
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
      };
    });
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
  ): QueueBatch {
    const b = this.current(queue);
    if (!b) throw new Error(`queue ${queue} has no batch.`);
    if (!b.steps.some((s) => s.step === step)) throw new Error(`${step} is not in queue ${queue}'s batch.`);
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
  if (!b) return `Queue ${queue} has no batch.`;
  const mark = { open: '[ ]', done: '[x]', skipped: '[skipped]' } as const;
  const waiting = !wait
    ? []
    : wait.open === null
      ? [
          `Waiting: the open PRs of ${wait.repo} cannot be counted (${wait.why}): the queue takes no new step until they can.`,
        ]
      : [
          `Waiting: merging catches up. ${wait.repo} has ${wait.open} open PRs (limit ${wait.limit}): the queue takes no new step and resumes at ${wait.limit} or fewer.`,
        ];
  return [
    `Queue ${queue}, batch ${b.batch}: ${b.steps.length} steps, frozen ${b.frozen}`,
    ...waiting,
    // B-368-T02: the agent outside NERV's runner on this batch.
    ...(agent
      ? [`Agent: ${agent.runner} on ${agent.step} since ${agent.since}${agent.ended ? `, ended ${agent.ended}` : ''}`]
      : []),
    ...b.steps.map(
      (s, i) => `${i + 1}. ${mark[s.state]} ${s.step}${s.pr ? ` · #${s.pr}` : ''}${s.note ? ` · ${s.note}` : ''}`,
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
