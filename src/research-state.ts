/**
 * F-256-T16: whether the researcher works, from the tables it writes: switched off, late or failed, each with since
 * when. The Roles section shows it, so this file has nothing that a page cannot load. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';

/** The schedule of NERV's own that wakes it once a day. */
export const OWN_SCHEDULE = 'nerv:researcher';
/** A day and a night without its day's work is late. */
export const RESEARCH_WITHIN_HOURS = 36;

/** What keeps the researcher from being in order, with since when; null when it works. */
export interface RoleTrouble {
  kind: 'off' | 'late' | 'failed';
  since: string | null;
  /** What the last failed round said. */
  why?: string;
}
/** When the researcher last did its day's work, and what is wrong with it now. */
export function researchState(db: DatabaseSync, now: Date): { at: string | null; trouble: RoleTrouble | null } {
  const has = (table: string) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  const off = { kind: 'off', since: null } as const;
  if (!has('schedules') || !has('schedule_runs')) return { at: null, trouble: off };
  const own = db.prepare('SELECT state,created FROM schedules WHERE id=?').get(OWN_SCHEDULE) as
    { state: string; created: string } | undefined;
  const runs = db
    .prepare("SELECT state,created FROM schedule_runs WHERE schedule_id=? AND state<>'skipped' ORDER BY created")
    .all(OWN_SCHEDULE) as { state: string; created: string }[];
  const at = runs.filter((r) => r.state === 'done').at(-1)?.created ?? null;
  if (own?.state !== 'on') return { at, trouble: off };
  const ended = runs.filter((r) => ['done', 'failed'].includes(r.state));
  const failing = ended.slice(ended.map((r) => r.state).lastIndexOf('done') + 1);
  if (failing.length) {
    const said = has('research_rounds')
      ? (db
          .prepare('SELECT failed FROM research_rounds WHERE failed IS NOT NULL AND at>=? ORDER BY at DESC LIMIT 1')
          .get(failing[0]!.created) as { failed: string } | undefined)
      : undefined;
    return { at, trouble: { kind: 'failed', since: failing[0]!.created, ...(said ? { why: said.failed } : {}) } };
  }
  const last = at ?? own.created;
  return {
    at,
    trouble:
      now.getTime() - Date.parse(last) > RESEARCH_WITHIN_HOURS * 3_600_000 ? { kind: 'late', since: last } : null,
  };
}
