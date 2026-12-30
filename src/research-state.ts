/**
 * F-256-T16: whether the researcher works, from the tables it writes: switched off, late or failed, each with since
 * when. The Roles section shows it, so this file has nothing that a page cannot load. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Note } from './research-round.ts';
import type { LastDone, RunResult } from './role-times.ts';

const HOUR = 3_600_000;

/** The schedule of NERV's own that wakes it once a day. */
export const OWN_SCHEDULE = 'nerv:researcher';
/** A day and a night without its day's work is late. */
export const RESEARCH_WITHIN_HOURS = 36;

type State = Partial<LastDone> & { result: RunResult | null };

/** The last day's work of the researcher, and what is wrong with it now. */
export function researchState(db: DatabaseSync, now: Date): State {
  const has = (table: string) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  if (!has('schedules') || !has('schedule_runs')) return { result: 'off' };
  const own = db.prepare('SELECT state,created,next_at AS next FROM schedules WHERE id=?').get(OWN_SCHEDULE) as
    { state: string; created: string; next: string | null } | undefined;
  const runs = db
    .prepare("SELECT state,created FROM schedule_runs WHERE schedule_id=? AND state<>'skipped' ORDER BY created")
    .all(OWN_SCHEDULE) as { state: string; created: string }[];
  const ended = runs.filter((r) => ['done', 'failed'].includes(r.state));
  const at = ended.at(-1)?.created ?? null;
  if (own?.state !== 'on') return { at, result: 'off' };
  const { next } = own;
  const open = runs.find((r) => r.state === 'pending' && now.getTime() - Date.parse(r.created) > HOUR);
  if (open) return { at: open.created, next, result: 'stuck', since: open.created };
  // Before it failed: a clock that stopped is late whatever its last run was.
  const last = at ?? own.created;
  if (now.getTime() - Date.parse(last) > RESEARCH_WITHIN_HOURS * HOUR)
    return {
      at: last,
      next,
      result: 'late',
      since: new Date(Date.parse(last) + RESEARCH_WITHIN_HOURS * HOUR).toISOString(),
    };
  const failing = ended.slice(ended.map((r) => r.state).lastIndexOf('done') + 1);
  if (failing.length) {
    const since = failing[0]!.created;
    const said = has('research_rounds')
      ? (db
          .prepare('SELECT failed FROM research_rounds WHERE failed IS NOT NULL AND at>=? ORDER BY at DESC LIMIT 1')
          .get(since) as { failed: string } | undefined)
      : undefined;
    return { at, next, result: 'failed', since, ...(said ? { why: said.failed } : {}) };
  }
  // It never ran yet: nothing is known of it.
  if (at === null) return { at, next, result: null };
  if (!proven(db, at)) return { at, next, result: 'unproven', since: at };
  const { n } = refused(db, at);
  return n
    ? { at, next, result: 'partly', since: at, why: `${n} of the pages it found could not be read` }
    : { at, next, result: 'done', since: at };
}

/** The pages the rounds of that day found and could not read. */
const refused = (db: DatabaseSync, day: string) =>
  db
    .prepare("SELECT coalesce(sum(json_extract(note,'$.refused')),0) AS n FROM research_rounds WHERE at>=?")
    .get(day) as {
    n: number;
  };

/** The note of that day says what GitHub showed; without one, every project has its note and none was due. */
function proven(db: DatabaseSync, day: string): boolean {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'research_rounds'").get() === undefined) return false;
  const rows = db
    .prepare('SELECT max(at) AS at,note,every FROM research_rounds WHERE note IS NOT NULL GROUP BY project')
    .all() as { at: string; note: string; every: number | null }[];
  const showed = (row: { note: string }) => {
    const { looked, known } = JSON.parse(row.note) as Pick<Note, 'looked' | 'known'>;
    return looked.length + known > 0;
  };
  const today = rows.filter((r) => r.at >= day);
  if (today.length) return today.every(showed);
  return rows.length > 0 && rows.every((r) => Date.parse(day) - Date.parse(r.at) < (r.every ?? 0) * 24 * HOUR);
}
