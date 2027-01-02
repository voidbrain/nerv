/**
 * F-185-T65: the mark of a step NERV put aside for a wait, kept in a table of its own (as the briefs are) so no reader
 * of the steps sees it. A put-aside step was never tried: it does not count towards two skips in a row. Plain
 * TypeScript over the queue database.
 */
import type { DatabaseSync } from 'node:sqlite';
import { PUT_ASIDE, realSkip } from './queue-runs.ts';

/** A step's progress; `aside`: NERV put the skipped step aside for a wait; `tooBig`: its job did, as too big (F-185-T79). */
export interface StepProgress<State extends string> {
  state: State;
  pr?: number | null;
  note?: string | null;
  aside?: boolean;
  tooBig?: boolean;
}

/** Makes the table; the notes from before the mark, which began with the words of PUT_ASIDE, are marked once. */
export function createAsides(db: DatabaseSync): void {
  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'queue_step_asides'").get();
  db.exec(
    'CREATE TABLE IF NOT EXISTS queue_step_asides(queue INTEGER NOT NULL, batch INTEGER NOT NULL, step TEXT NOT NULL, ' +
      'PRIMARY KEY(queue, batch, step))',
  );
  if (!fresh) return;
  for (const words of Object.values(PUT_ASIDE))
    db.prepare(
      "INSERT OR IGNORE INTO queue_step_asides SELECT queue, batch, step FROM queue_steps WHERE state = 'skipped' AND substr(note, 1, ?) = ?",
    ).run(words.length, words);
}

/** An SQL test, 1 or 0, that the step row `t` (of queue_steps) was put aside. */
const asideSql = (t: string): string =>
  `EXISTS (SELECT 1 FROM queue_step_asides a WHERE a.queue = ${t}.queue AND a.batch = ${t}.batch AND a.step = ${t}.step)`;

interface TwiceRow {
  queue: number;
  batch: number;
  step: string;
  reason: string | null;
  before: string | null;
  now: number;
  was: number;
}

/**
 * The steps a queue skipped in two batches in a row, with the later skip's reason, until a later batch of that queue
 * takes the step again. A skip that was put aside or released was never tried: it does not count.
 */
export function skippedTwiceRows(
  db: DatabaseSync,
): { queue: number; batch: number; step: string; reason: string | null }[] {
  const real = (note: string | null, aside: number) => realSkip({ state: 'skipped', note, aside: !!aside });
  const rows = db
    .prepare(
      `SELECT s.queue, s.batch, s.step, s.note AS reason, p.note AS before, ${asideSql('s')} AS now, ${asideSql('p')} AS was ` +
        'FROM queue_steps s JOIN queue_steps p ON p.queue = s.queue AND p.batch = s.batch - 1 AND p.step = s.step ' +
        "WHERE s.state = 'skipped' AND p.state = 'skipped' AND NOT EXISTS (SELECT 1 FROM queue_steps l WHERE " +
        'l.queue = s.queue AND l.batch > s.batch AND l.step = s.step) ORDER BY s.queue, s.batch, s.position',
    )
    .all() as unknown as TwiceRow[];
  return rows.flatMap(({ before, now, was, ...r }) => (real(before, was) && real(r.reason, now) ? [r] : []));
}

/** The steps of a batch that were put aside. */
export function asideSteps(db: DatabaseSync, queue: number, batch: number): Set<string> {
  const rows = db.prepare('SELECT step FROM queue_step_asides WHERE queue = ? AND batch = ?').all(queue, batch);
  return new Set(rows.map((r) => String(r['step'])));
}

/** Sets or clears a step's mark: any later progress of the step clears what the last one set. */
export function markAside(db: DatabaseSync, queue: number, batch: number, step: string, on: boolean): void {
  db.prepare('DELETE FROM queue_step_asides WHERE queue = ? AND batch = ? AND step = ?').run(queue, batch, step);
  if (on) db.prepare('INSERT INTO queue_step_asides(queue, batch, step) VALUES(?, ?, ?)').run(queue, batch, step);
}
