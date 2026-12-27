/**
 * F-185-T43, F-251-T01: giving a queue's open steps back to the order. A released step is skipped with no skip mark, so
 * nothing holds it: another queue's freeze may take it, and the queue's own next freeze carries it if none did.
 */
import type { DatabaseSync } from 'node:sqlite';
import { RELEASED_NOTE } from './queue-runs.ts';
import type { QueueBatch, QueueStore } from './queue-store.ts';

/** Skips the batch's open steps with `note`, but `keep` (the steps a job of the stopped queue has started). */
export function releaseOpenSteps(
  db: DatabaseSync,
  batch: QueueBatch | null,
  note: string,
  now: Date,
  keep: ReadonlySet<string> = new Set(),
): void {
  for (const s of batch?.steps ?? []) {
    if (s.state !== 'open' || keep.has(s.step)) continue;
    db.prepare(
      "UPDATE queue_steps SET state = 'skipped', note = ?, updated = ? WHERE queue = ? AND batch = ? AND step = ?",
    ).run(note, now.toISOString(), batch!.queue, batch!.batch, s.step);
    db.prepare('DELETE FROM queue_skip_marks WHERE step = ?').run(s.step);
  }
}

/**
 * F-251-T01: a Stop's release. A step that has a job stays, also when that job is over: it may wait for its usage limit,
 * for its PR's card or for its next try, with its work on its branch. A batch that an agent outside NERV works on stays
 * whole: NERV does not know which steps it began. Once it ended, its last step stays.
 */
export function releaseUnstarted(
  store: Pick<QueueStore, 'current' | 'agent' | 'grants'>,
  db: DatabaseSync,
  queue: number,
  now: Date,
): void {
  const b = store.current(queue);
  const outside = b && store.agent(queue, b.batch);
  if (!b || (outside && !outside.ended)) return;
  const started = new Set(store.grants.jobs(queue, b.batch).map((j) => j.step));
  if (outside) started.add(outside.step);
  releaseOpenSteps(db, b, RELEASED_NOTE, now, started);
}
