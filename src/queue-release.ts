/**
 * F-185-T43, F-251-T01: giving a queue's open steps back to the order. A released step is skipped with no skip mark, so
 * nothing holds it: another queue's freeze may take it, and the queue's own next freeze carries it if none did.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { QueueBatch } from './queue-store.ts';

/** The note of a step a Stop gave back to the order, never started by a job of the stopped queue. */
export const RELEASED_NOTE = 'released by a Stop';

/** Skips the batch's open steps with `note`, but `keep` (the step of the running job a Stop leaves with its queue). */
export function releaseOpenSteps(
  db: DatabaseSync,
  batch: QueueBatch | null,
  note: string,
  now: Date,
  keep?: string,
): void {
  for (const s of batch?.steps ?? []) {
    if (s.state !== 'open' || s.step === keep) continue;
    db.prepare(
      "UPDATE queue_steps SET state = 'skipped', note = ?, updated = ? WHERE queue = ? AND batch = ? AND step = ?",
    ).run(note, now.toISOString(), batch!.queue, batch!.batch, s.step);
    db.prepare('DELETE FROM queue_skip_marks WHERE step = ?').run(s.step);
  }
}
