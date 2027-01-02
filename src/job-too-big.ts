/**
 * F-185-T79, B-551-T02: what a queue's job said of its own step when it ended: the skip it recorded, or, from an agent
 * without the queue's tool, the line of its last message that its step is too big for one job. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { REPAIR_STEP } from './at-work.ts';
import { checkStepNote } from './queue-step-note.ts';
import { QueueStore } from './queue-store.ts';
import { TOO_BIG_LINE } from './queue-too-big.ts';

const mine = (db: DatabaseSync, jobId: string, state: 'open' | 'skipped') => {
  const has = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  if (!has('queue_jobs') || !has('queue_steps')) return undefined;
  return db
    .prepare(
      "SELECT s.queue, s.batch, s.step, s.note FROM queue_jobs j JOIN queue_steps s ON s.queue = j.queue AND s.batch = j.batch AND s.step = j.step WHERE j.job_id = ? AND j.state = 'running' AND s.state = ?",
    )
    .get(jobId, state) as { queue: number; batch: number; step: string; note: string | null } | undefined;
};

/** The skip note when this queue job skipped its step, else null. */
export function skippedStep(db: DatabaseSync, jobId: string): { note: string | null } | null {
  const row = mine(db, jobId, 'skipped');
  return row ? { note: row.note } : null;
}

/** The note, or NERV's own words when it is one that NERV refuses: an agent's words never stop the end of its job. */
function taken(note: string): string {
  try {
    checkStepNote('skipped', note);
    return note;
  } catch {
    // The reason is in the job's last message, which its run keeps.
    return 'The step is too big for one job; its words could not be kept as a note.';
  }
}

/** Sets the job's own open step aside with the mark when `text`, its last message, has the line; a repair has no mark. */
export function setAsideAsSaid(db: DatabaseSync, jobId: string, text: string, now = new Date()): void {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .findLast((l) => l.startsWith(TOO_BIG_LINE + ' '));
  const note = line
    ?.slice(TOO_BIG_LINE.length)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 500);
  if (!note) return;
  const row = mine(db, jobId, 'open');
  if (!row || REPAIR_STEP.test(row.step)) return;
  const queues = new QueueStore(db);
  if (queues.current(row.queue)?.batch !== row.batch) return;
  // Both or neither: a step set aside without its mark would wait for somebody to read its words.
  db.exec('SAVEPOINT too_big');
  try {
    queues.progress(row.queue, row.step, { state: 'skipped', note: taken(note), tooBig: true }, now);
  } catch (e) {
    db.exec('ROLLBACK TO too_big');
    console.error(`${row.step} was not set aside as too big: ${e instanceof Error ? e.message : String(e)}`);
  }
  db.exec('RELEASE too_big');
}
