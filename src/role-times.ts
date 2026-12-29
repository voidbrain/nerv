/**
 * F-256-T15: when each role and each look of src/keeper-duties.ts was last seen done, from NERV's own database: the
 * readings of the keepers, the schedules, the jobs, the Eva receipts, the messages and the owner's answers. Times only,
 * no text. What nothing recorded is null. `roleState` says from it whether a role is filled; the page shares it. Plain
 * TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { DUTIES, ROLES, type Evidence, type ProjectRole } from './keeper-duties.ts';

/** When something was last seen done; null when nothing says so. `unread`: the projects that could not be read. */
export interface LastDone {
  at: string | null;
  unread: number;
}
/** What GET /api/live-index/roles answers: by the id of each role that is seen, and of each duty that is a look. */
export interface RoleTimes {
  roles: Record<string, LastDone>;
  duties: Record<string, LastDone>;
}

export type RoleState = 'open' | 'part' | 'unproven' | 'unknown' | 'late' | 'filled';

/** What the one that ran wrote itself, a start or an end: it says nothing of what was done. */
const OWN_WORD: readonly string[] = ['schedules', 'coding-runs', 'eva-jobs', 'messages'];

/** Filled only when somebody has it, nothing of it is missing, and what it did was seen in its time. */
export function roleState(r: ProjectRole, last: LastDone | null | undefined, now = new Date()): RoleState {
  if (!r.by?.length || !r.seen) return 'open';
  if (r.step) return 'part';
  if ('check' in r.seen.evidence) return 'filled';
  if (!last?.at || last.unread) return 'unknown';
  if ('record' in r.seen.evidence && OWN_WORD.includes(r.seen.evidence.record)) return 'unproven';
  const { within } = r.seen;
  return within && now.getTime() - Date.parse(last.at) > within * 3_600_000 ? 'late' : 'filled';
}

type Records = Extract<Evidence, { record: string }>['record'];

const NEWEST: Record<Records, [table: string, sql: string]> = {
  looks: ['keeper_readings', 'SELECT max(at) AS at FROM keeper_readings'],
  schedules: ['schedule_runs', "SELECT max(created) AS at FROM schedule_runs WHERE state <> 'skipped'"],
  'coding-runs': ['coding_runs', 'SELECT max(ended) AS at FROM coding_runs'],
  'eva-jobs': ['eva_jobs', 'SELECT max(ended) AS at FROM eva_jobs'],
  messages: ['deliveries', 'SELECT max(created) AS at FROM deliveries'],
  // A standing approval answers by itself, and an old card runs out by itself: neither is the owner.
  answers: [
    'approvals',
    "SELECT max(decided) AS at FROM approvals WHERE decision IN ('approve','reject','edit') AND source NOT LIKE 'grant:%'",
  ],
};
/** As old as the project read longest ago: one that was read does not speak for the others. */
const LOOK =
  'SELECT min(CASE WHEN unread IS NULL THEN at END) AS at, count(unread) AS unread FROM keeper_readings ' +
  'WHERE kind = ?1 AND (?2 IS NULL OR project = ?2)';

export function readRoleTimes(db: DatabaseSync): RoleTimes {
  // The tables of a base that never did the work do not exist.
  const has = (table: string) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  const look = (kind: string, project: string | null): LastDone =>
    has('keeper_readings')
      ? { ...(db.prepare(LOOK).get(kind, project) as unknown as LastDone) }
      : { at: null, unread: 0 };
  const last = (evidence: Evidence): LastDone => {
    if ('duty' in evidence) return look(evidence.duty, evidence.project ?? null);
    if ('check' in evidence) return { at: null, unread: 0 };
    const [table, sql] = NEWEST[evidence.record];
    return { at: has(table) ? (db.prepare(sql).get() as { at: string | null }).at : null, unread: 0 };
  };
  return {
    roles: Object.fromEntries(ROLES.flatMap((r) => (r.seen ? [[r.id, last(r.seen.evidence)]] : []))),
    duties: Object.fromEntries(DUTIES.flatMap((d) => (d.look ? [[d.id, look(d.id, null)]] : []))),
  };
}
