/**
 * F-256-T15: the last run of each role and each look of src/keeper-duties.ts, with its result, from NERV's own database:
 * the readings of the keepers, the schedules, the jobs, the Eva receipts, the messages and the owner's answers. A run
 * counts by what it left that can be checked again, never by its own start or end (owner, 2026-12-30: "can fake / think
 * has run?"). Times and counts, no text. What nothing recorded is null. `roleState` says from it whether a role is
 * filled; the page shares it. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { researchState } from './research-state.ts';
import { DUTIES, KEEPERS_SCHEDULE, ROLES, type Evidence, type ProjectRole } from './keeper-duties.ts';

/** `off`: the owner has it switched off. `partly`: it did not read all it should. `stuck`: it started and has no end. `late`: it did not start in its time. */
export type RunResult = 'done' | 'found' | 'failed' | 'partly' | 'stuck' | 'late' | 'unproven' | 'off';

export interface LastDone {
  /** When it was last seen; null when nothing says so. */
  at: string | null;
  result: RunResult | null;
  /** The projects it read, those it did not, and what it found wrong in them. */
  read: number;
  unread: number;
  found: number;
  /** Its next start, for what has a time. */
  next: string | null;
  /** Since when it is as `result` says; null when nothing tells. */
  since: string | null;
  /** F-256-T16: what the last failed run said. */
  why?: string;
}
/** What GET /api/live-index/roles answers: by the id of each role that is seen, and of each duty that is a look. */
export interface RoleTimes {
  roles: Record<string, LastDone>;
  duties: Record<string, LastDone>;
}

export type RoleState = 'open' | 'part' | 'unknown' | 'filled' | Exclude<RunResult, 'done' | 'found'>;

/** Filled only when somebody has it, nothing of it is missing, and what it did was seen in its time. */
export function roleState(r: ProjectRole, last: LastDone | null | undefined, now = new Date()): RoleState {
  if (!r.by?.length || !r.seen) return 'open';
  if (last?.result === 'off') return 'off';
  if (r.step) return 'part';
  if (!last?.at || !last.result) return 'unknown';
  if (last.result !== 'done' && last.result !== 'found') return last.result;
  const { within } = r.seen;
  return within && now.getTime() - Date.parse(last.at) > within * HOUR ? 'late' : 'filled';
}

const HOUR = 3_600_000;
/** A job ends after 30 minutes and a schedule's check in a few: with no end after this, it hangs. */
const STUCK_MS = HOUR;
/** The scheduler looks every few minutes at what is due. */
const START_LATE_MS = HOUR;
const NONE: LastDone = { at: null, result: null, read: 0, unread: 0, found: 0, next: null, since: null };

export interface RunFacts {
  now: Date;
  /** The projects a look must reach. */
  projects: readonly string[];
  /** Whether a project's history has this commit: a reading of one it does not have was made up. */
  commit(project: string, sha: string): boolean;
}
interface ReadingRow {
  project: string;
  kind: string;
  unread: string | null;
  at: string;
  main: string | null;
}

const hasTable = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

/** The commits the readings name, for `RunFacts.commit`. */
export const readCommits = (db: DatabaseSync): { project: string; main: string }[] =>
  hasTable(db, 'keeper_readings') && hasMain(db)
    ? (db.prepare('SELECT DISTINCT project, main FROM keeper_readings WHERE main IS NOT NULL').all() as never)
    : [];
/** A base that did not look since its update has no such column. */
const hasMain = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM pragma_table_info('keeper_readings') WHERE name = 'main'").get() !== undefined;

export function readRoleTimes(db: DatabaseSync, { now, projects, commit }: RunFacts): RoleTimes {
  // The tables of a base that never did the work do not exist.
  const has = (table: string) => hasTable(db, table);
  const iso = (ms: number) => new Date(ms).toISOString();
  const old = (at: string, ms: number) => now.getTime() - Date.parse(at) > ms;
  const readings = has('keeper_readings')
    ? (db
        .prepare(`SELECT project, kind, unread, at, ${hasMain(db) ? 'main' : 'NULL AS main'} FROM keeper_readings`)
        .all() as unknown as ReadingRow[])
    : [];
  const wrong = has('keeper_findings')
    ? (db.prepare('SELECT project, kind FROM keeper_findings').all() as { project: string; kind: string }[])
    : [];
  const real = (r: ReadingRow) => r.unread === null && r.main !== null && commit(r.project, r.main);
  const next = has('schedules')
    ? ((
        db.prepare("SELECT next_at FROM schedules WHERE id = ? AND state = 'on'").get(KEEPERS_SCHEDULE) as
          { next_at: string | null } | undefined
      )?.next_at ?? null)
    : null;

  /** A look of every project, or of one: as old as the project read longest ago, so none speaks for the others. */
  const look = (kind: string | null, project: string | null, within?: number): LastDone => {
    const rows = readings.filter((r) => (!kind || r.kind === kind) && (!project || r.project === project));
    if (!rows.length) return NONE;
    const names = [...new Set([...(project ? [] : projects), ...rows.map((r) => r.project)])];
    const newest = names.flatMap((name) => {
      const good = rows.filter((r) => r.project === name && real(r)).map((r) => r.at);
      return good.length ? [good.sort().at(-1)!] : [];
    });
    const found = wrong.filter((f) => (!kind || f.kind === kind) && (!project || f.project === project)).length;
    const at = newest.sort()[0] ?? rows.map((r) => r.at).sort()[0]!;
    const unproven = rows.some((r) => r.unread === null && !real(r));
    const count = { read: newest.length, unread: names.length - newest.length, found };
    const late = within !== undefined && old(at, within * HOUR);
    const result = late ? 'late' : unproven ? 'unproven' : count.unread ? 'partly' : found ? 'found' : 'done';
    return { ...NONE, ...count, at, result, since: late ? iso(Date.parse(at) + within * HOUR) : at };
  };

  /** Its proof is what it started: the readings of every project, made since. */
  const scheduler = (): LastDone => {
    if (!has('schedule_runs')) return NONE;
    const runs = db
      .prepare(
        "SELECT slot, state, created FROM schedule_runs WHERE schedule_id = ? AND state <> 'skipped' ORDER BY created DESC LIMIT 2",
      )
      .all(KEEPERS_SCHEDULE) as { slot: string; state: string; created: string }[];
    const run = runs.find((r) => r.state !== 'pending' || old(r.created, STUCK_MS));
    const at = run?.created ?? null;
    if (next && old(next, START_LATE_MS)) return { ...NONE, at, next, result: 'late', since: next };
    if (!run) return { ...NONE, next };
    const seen = new Set(readings.filter((r) => r.at >= run.slot && real(r)).map((r) => r.project));
    const unread = projects.filter((p) => !seen.has(p)).length;
    const result =
      run.state === 'pending'
        ? 'stuck'
        : run.state !== 'done'
          ? 'failed'
          : !seen.size
            ? 'unproven'
            : unread
              ? 'partly'
              : 'done';
    return { ...NONE, at, next, result, read: seen.size, unread, since: at };
  };

  /** The oldest run that hangs, else the newest that ended; `proof` is the SQL that says what it left. */
  const ended = (table: string, skip: string, failed: string, proof: string): LastDone => {
    if (!has(table)) return NONE;
    const hung = db
      .prepare(`SELECT started FROM ${table} WHERE state = 'running' AND started < ? ORDER BY started LIMIT 1`)
      .get(iso(now.getTime() - STUCK_MS)) as { started: string } | undefined;
    if (hung) return { ...NONE, at: hung.started, result: 'stuck', since: hung.started };
    const run = db
      .prepare(
        `SELECT ended, (${failed}) AS failed, (${proof}) AS proven FROM ${table} WHERE ended IS NOT NULL AND NOT (${skip}) ORDER BY ended DESC LIMIT 1`,
      )
      .get() as { ended: string; failed: number; proven: number } | undefined;
    if (!run) return NONE;
    return {
      ...NONE,
      at: run.ended,
      result: run.failed ? 'failed' : run.proven ? 'done' : 'unproven',
      since: run.ended,
    };
  };

  /** NERV's own checks on main: the CI run of the last commit is what shows them. */
  const checks = (): LastDone => {
    const ci = look('main-ci', OWN_PROJECT);
    return ci.result === 'found' ? { ...ci, result: 'failed' } : ci;
  };

  const records: Record<Extract<Evidence, { record: string }>['record'], (within?: number) => LastDone> = {
    looks: (within) => {
      const seen = { ...look(null, null, within), next };
      // F-256-T13: a finding that the round after a look left without an outcome.
      const open = has('keeper_outcomes')
        ? (db.prepare(WITHOUT_OUTCOME).get(iso(now.getTime() - OUTCOME_LATE_MS)) as { since: string | null }).since
        : null;
      return open && (seen.result === 'found' || seen.result === 'done')
        ? { ...seen, result: 'partly', since: open }
        : seen;
    },
    schedules: scheduler,
    // The commit NERV found on the job's branch, and the files it changes.
    'coding-runs': () =>
      ended('coding_runs', "result = 'stopped'", "result = 'failed'", 'head IS NOT NULL AND files_changed > 0'),
    // NERV writes the receipt, not the program that ran.
    'eva-jobs': () =>
      ended('eva_jobs', "state = 'cancelled'", "state NOT IN ('completed', 'reconciled')", "state <> 'running'"),
    // F-256-T17: the proposals themselves; one that names nothing shows nothing.
    plans: (within = LATE_PLAN_HOURS) => {
      const row = has('plans')
        ? (db
            .prepare("SELECT at, json_array_length(plan,'$.next') + json_array_length(plan,'$.look') AS n FROM plans")
            .get() as { at: string; n: number } | undefined)
        : undefined;
      if (!row) return NONE;
      const late = old(row.at, within * HOUR);
      const since = late ? iso(Date.parse(row.at) + within * HOUR) : row.at;
      return { ...NONE, at: row.at, result: late ? 'late' : row.n ? 'done' : 'unproven', since };
    },
    // The notes it wrote, with what GitHub showed (src/research-state.ts).
    research: () => ({ ...NONE, ...researchState(db, now) }),
    // The owner opened it.
    messages: () => {
      // F-256-T13: a question of a finding that she did not bring within a day.
      const kept = has('keeper_outcomes')
        ? (db.prepare(NOT_BROUGHT).get(iso(now.getTime() - 24 * HOUR)) as { since: string | null }).since
        : null;
      const row = has('deliveries')
        ? (db
            .prepare(
              'SELECT created, read_at IS NOT NULL AS opened FROM deliveries ORDER BY read_at IS NULL, created DESC LIMIT 1',
            )
            .get() as { created: string; opened: number } | undefined)
        : undefined;
      if (kept) return { ...NONE, at: row?.created ?? null, result: 'late', since: kept };
      if (!row) return NONE;
      return { ...NONE, at: row.created, result: row.opened ? 'done' : 'unproven', since: row.created };
    },
    // A standing approval answers by itself, and an old card runs out by itself: neither is the owner.
    answers: () => {
      const at = has('approvals')
        ? (
            db
              .prepare(
                "SELECT max(decided) AS at FROM approvals WHERE decision IN ('approve','reject','edit') AND source NOT LIKE 'grant:%'",
              )
              .get() as { at: string | null }
          ).at
        : null;
      return at ? { ...NONE, at, result: 'done', since: at } : NONE;
    },
  };
  const last = ({ evidence, within }: NonNullable<ProjectRole['seen']>): LastDone => {
    if ('check' in evidence) return checks();
    if ('duty' in evidence) return { ...look(evidence.duty, evidence.project ?? null, within), next: null };
    return records[evidence.record](within);
  };
  return {
    roles: Object.fromEntries(ROLES.flatMap((r) => (r.seen ? [[r.id, last(r.seen)]] : []))),
    duties: Object.fromEntries(DUTIES.flatMap((d) => (d.look ? [[d.id, look(d.id, null)]] : []))),
  };
}

const LATE_PLAN_HOURS = 3;
/** The round that gives the outcomes comes right after the look. */
const OUTCOME_LATE_MS = 2 * HOUR;
const WITHOUT_OUTCOME =
  'SELECT min(f.since) AS since FROM keeper_findings f LEFT JOIN keeper_outcomes o ON o.project = f.project AND ' +
  'o.kind = f.kind AND o.subject = f.subject AND o.cleared IS NULL WHERE o.project IS NULL AND f.since < ?';
const NOT_BROUGHT =
  "SELECT min(at) AS since FROM keeper_outcomes WHERE outcome = 'owner' AND told IS NULL AND cleared IS NULL AND at < ?";

/** The project whose CI runs the tests of NERV's own checks. */
const OWN_PROJECT = 'nerv';
