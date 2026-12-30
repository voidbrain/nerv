/**
 * F-256-T16: whether the researcher works, from the tables it writes: switched off, late or failed, each with since
 * when. The Roles section shows it, so this file has nothing that a page cannot load. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { LastDone, RunResult } from './role-times.ts';

const HOUR = 3_600_000;

/** The schedule of NERV's own that wakes it once a day. */
export const OWN_SCHEDULE = 'nerv:researcher';
/** A day and a night without its day's work is late. */
export const RESEARCH_WITHIN_HOURS = 36;

type State = Partial<LastDone> & { result: RunResult };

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
  return { at, next, result: 'done', since: at };
}
