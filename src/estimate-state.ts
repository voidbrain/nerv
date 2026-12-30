/**
 * F-258-T10: whether the estimator works, from the proposals it left: late, stuck, failed or not proven, each with since
 * when. The Roles section shows it, so this file has nothing that a page cannot load. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { LastDone } from './role-times.ts';
import { notRead, type WeekRun } from './week-run.ts';

const HOUR = 3_600_000;

/** The schedule of NERV's own that starts it. */
export const ESTIMATOR_SCHEDULE = 'nerv:estimator';
/** A week and a day without a proposal is late. */
export const ESTIMATE_WITHIN_HOURS = 8 * 24;

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

const lastRun = (db: DatabaseSync): { at: string; run: WeekRun | null; failed: string | null } | null => {
  if (!has(db, 'hour_proposals')) return null;
  const row = db.prepare('SELECT at,run,failed FROM hour_proposals ORDER BY at DESC LIMIT 1').get() as
    { at: string; run: string | null; failed: string | null } | undefined;
  return row ? { ...row, run: row.run === null ? null : (JSON.parse(row.run) as WeekRun) } : null;
};

/** The commits the last proposal says it was made from. */
export const estimateCommits = (db: DatabaseSync): { project: string; main: string }[] =>
  Object.entries(lastRun(db)?.run?.commits ?? {}).map(([project, main]) => ({ project, main }));

export function estimateState(
  db: DatabaseSync,
  now: Date,
  commit: (project: string, sha: string) => boolean,
): Partial<LastDone> {
  if (!has(db, 'schedules') || !has(db, 'schedule_runs')) return {};
  const own = db.prepare('SELECT created,next_at AS next FROM schedules WHERE id=?').get(ESTIMATOR_SCHEDULE) as
    { created: string; next: string | null } | undefined;
  if (!own) return {};
  const { next } = own;
  const open = db
    .prepare("SELECT created FROM schedule_runs WHERE schedule_id=? AND state='pending' ORDER BY created LIMIT 1")
    .get(ESTIMATOR_SCHEDULE) as { created: string } | undefined;
  if (open && now.getTime() - Date.parse(open.created) > HOUR)
    return { at: open.created, next, result: 'stuck', since: open.created };
  const last = lastRun(db);
  // Before it failed: a clock that stopped is late whatever its last run was.
  const from = Date.parse(last?.at ?? own.created) + ESTIMATE_WITHIN_HOURS * HOUR;
  if (now.getTime() > from) return { at: last?.at ?? null, next, result: 'late', since: new Date(from).toISOString() };
  if (!last) return { next };
  const { at, run, failed } = last;
  if (!run) return { at, next, result: 'failed', since: at, ...(failed ? { why: failed } : {}) };
  const made = Object.entries(run.commits);
  const proven = made.length > 0 && made.every(([project, sha]) => commit(project, sha));
  const found = run.projects.filter((p) => p.doubt).length;
  const why = notRead(run);
  const read = run.projects.filter((p) => p.doubt !== 'failed' && !run.todo.includes(p.project)).length;
  const unread = new Set([...run.projects.map((p) => p.project), ...run.todo]).size - read;
  const result = !proven ? 'unproven' : why ? 'partly' : found ? 'found' : 'done';
  return { at, next, result, read, unread, found, since: at, ...(why ? { why } : {}) };
}
