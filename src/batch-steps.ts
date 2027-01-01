/** The steps of a queue's batch on their way into the store: one check and one write, for a new batch and an open one. */
import type { DatabaseSync } from 'node:sqlite';
import { BATCH_SIZE } from './queues.ts';

export const STEP = /^[^\s:]{1,100}:[^\s]{1,100}$/;
/** F-185-T42: the open steps a batch holds at most once steps of other repositories came beside its own. */
export const MOST_OPEN = 2 * BATCH_SIZE;

/** Refuses what no batch may hold. A newline would forge lines in the batch text agents read back. */
export function checkBatchSteps(steps: readonly string[], briefs: Readonly<Record<string, string>> = {}): void {
  if (!steps.length || steps.length > BATCH_SIZE) throw new Error(`A batch holds 1 to ${BATCH_SIZE} steps.`);
  if (new Set(steps).size !== steps.length) throw new Error('A step is in the batch twice.');
  const bad = steps.find((s) => !STEP.test(s));
  if (bad) throw new Error(`${bad} is not a step reference (repository:ID).`);
  for (const [step, brief] of Object.entries(briefs)) {
    if (!steps.includes(step)) throw new Error(`${step} is not in the batch: a brief is for one of its steps.`);
    if (typeof brief !== 'string' || !brief.trim() || brief.length > 200)
      throw new Error('A brief is up to 200 characters, and not empty.');
    if (/[\u0000-\u001f\u007f]/.test(brief)) throw new Error('A brief is one line, with no control characters.');
  }
}

/** Writes checked steps with their briefs, from position `from`; the caller holds the transaction. */
export function writeBatchSteps(
  db: DatabaseSync,
  { queue, batch, from }: { queue: number; batch: number; from: number },
  steps: readonly string[],
  briefs: Readonly<Record<string, string>> = {},
): void {
  const add = db.prepare("INSERT INTO queue_steps(queue, batch, position, step, state) VALUES(?, ?, ?, ?, 'open')");
  const brief = db.prepare('INSERT INTO queue_step_briefs(queue, batch, step, brief) VALUES(?, ?, ?, ?)');
  // F-170-T15: a frozen step is no longer a night draft (Confirm batch, or a queue that froze it by hand).
  const undraft = db.prepare('DELETE FROM queue_drafts WHERE step = ?');
  steps.forEach((step, i) => {
    add.run(queue, batch, from + i, step);
    undraft.run(step);
  });
  for (const [step, text] of Object.entries(briefs)) brief.run(queue, batch, step, text.trim());
}
