/**
 * F-185-T79: the steps a job set aside because they are too big for one job. It is a mark of its own, kept beside the
 * skip: the project's keeper finds such a step at its next look, a job of the queues splits it in the backlog
 * (src/keeper-routes.ts, 'too-big'), and the finding goes once the step has fewer hours. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import type { Found, Reading } from './keeper.ts';
import { inProgress, type LiveIndexGraphView } from './live-index.ts';
import { BIG_STEP_HOURS } from './queue-projects.ts';
import { agentHoursOf } from './queues.ts';

/** Words that say it without the mark. */
export const SAYS_TOO_BIG = /\btoo (?:big|large)\b/i;

const table = (db: DatabaseSync) =>
  db.exec(
    'CREATE TABLE IF NOT EXISTS queue_too_big(step TEXT NOT NULL, queue INTEGER NOT NULL, batch INTEGER NOT NULL, ' +
      'note TEXT NOT NULL, at TEXT NOT NULL, hours REAL, PRIMARY KEY(step, queue, batch))',
  );

/** What a job said of its step in a batch: too big with why, or `note` null, which takes it back. */
export function keepTooBig(
  db: DatabaseSync,
  { step, queue, batch }: { step: string; queue: number; batch: number },
  note: string | null,
  now: Date,
): void {
  table(db);
  if (note === null)
    db.prepare('DELETE FROM queue_too_big WHERE step = ? AND queue = ? AND batch = ?').run(step, queue, batch);
  else
    db.prepare(
      'INSERT INTO queue_too_big(step, queue, batch, note, at) VALUES(?, ?, ?, ?, ?) ' +
        'ON CONFLICT(step, queue, batch) DO UPDATE SET note = excluded.note',
    ).run(step, queue, batch, redactOutput(note), now.toISOString());
}

const DONE = new Set(['implemented', 'verified', 'closed']);

/**
 * The project's steps whose last such mark still holds: as many hours as when it was first looked at, or more than one
 * job takes. One that somebody works on is held.
 */
export function tooBigReading(
  db: DatabaseSync,
  graph: LiveIndexGraphView,
  project: string,
  now: Date,
  queued: ReadonlySet<string>,
): Reading {
  if (graph.state !== 'ready') return { unread: 'The step graph was not read.' };
  if (graph.unknown.some((u) => u.repo === project)) return { unread: 'The step graph does not have this project.' };
  table(db);
  const found: Found[] = [];
  const held: string[] = [];
  for (const n of graph.graph.nodes) {
    if (n.repo !== project || n.state === 'done' || DONE.has(n.status)) continue;
    const marks = db
      .prepare('SELECT rowid AS id, note, at, hours FROM queue_too_big WHERE step = ? ORDER BY at DESC, rowid DESC')
      .all(n.id) as { id: number; note: string; at: string; hours: number | null }[];
    const last = marks[0];
    if (!last) continue;
    const hours = agentHoursOf(n);
    if (last.hours === null && hours !== null)
      db.prepare('UPDATE queue_too_big SET hours = ? WHERE rowid = ?').run(hours, last.id);
    if (hours !== null && hours <= BIG_STEP_HOURS && last.hours !== null && hours < last.hours) continue;
    if (inProgress(n, queued, now)) {
      held.push(n.id);
      continue;
    }
    const times = marks.length > 1 ? `, ${marks.length} times now` : '';
    found.push({
      subject: n.id,
      // As a late look's: its job needs the number, the owner reads it without; a title is one sentence here.
      what: `A step is too big for one job${times}: "${n.title.replace(/[.!?] +/g, ', ')}" (${n.id}). ${last.note}`,
      clears: `It is split: it has fewer hours than before, at most ${BIG_STEP_HOURS}.`,
      since: last.at,
    });
  }
  return { found, ...(held.length ? { held } : {}) };
}
