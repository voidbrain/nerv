/**
 * F-185-T01 (docs/decisions/workshop-v2.md, 5c): each queue's closed batch, kept in NERV's SQLite (operational state,
 * not git), so agents read their batch and write their progress back instead of editing a queue file. Which steps a
 * batch holds comes from src/queues.ts; this module only keeps them. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { BATCH_SIZE, OPEN_PR_LIMIT, prWait, type OpenPrCount, type PrWait } from './queues.ts';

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
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS queue_batches(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, ' +
        'PRIMARY KEY(queue, batch));' +
        'CREATE TABLE IF NOT EXISTS queue_steps(queue INTEGER NOT NULL, batch INTEGER NOT NULL, position INTEGER NOT NULL, ' +
        'step TEXT NOT NULL, state TEXT NOT NULL, pr INTEGER, note TEXT, updated TEXT, PRIMARY KEY(queue, batch, step))',
    );
  }

  /** The queue's latest batch, or null before its first. */
  current(queue: number): QueueBatch | null {
    const b = this.db
      .prepare('SELECT batch, frozen FROM queue_batches WHERE queue = ? ORDER BY batch DESC LIMIT 1')
      .get(queue) as { batch: number; frozen: string } | undefined;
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
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.current(queue)!;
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

/** The batch as the queue file showed it: one line per step, [x] done with its PR, [skipped] with why. */
export function queueBatchText(b: QueueBatch | null, queue: number, wait: PrWait | null = null): string {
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
    ...b.steps.map(
      (s, i) => `${i + 1}. ${mark[s.state]} ${s.step}${s.pr ? ` · #${s.pr}` : ''}${s.note ? ` · ${s.note}` : ''}`,
    ),
  ].join('\n');
}
