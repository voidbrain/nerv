/**
 * F-256-T15: the last run of each role and each look of src/keeper-duties.ts, with its result, from NERV's own database:
 * the readings of the keepers, the schedules, the jobs, the Eva receipts, the messages and the owner's answers. A run
 * counts by what it left that can be checked again, never by its own start or end (owner, 2026-12-30: "can fake / think
 * has run?"). Times and counts, no text. What nothing recorded is null. `roleState` says from it whether a role is
 * filled; the page shares it. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { placesView, type PlacesView } from './at-work.ts';
import type { RepairLimits } from './config-switches.ts';
import { estimateCommits, estimateState } from './estimate-state.ts';
import { landingFindings, LandingRounds } from './landing-rounds.ts';
import { REVIEW_LATE_MS } from './pr-reviews.ts';
import { researchState } from './research-state.ts';
import { SILENT_MS, SILENT_WHY } from './silent-look.ts';
import type { RolePurpose } from './role-purpose.ts';
import { readRoleRuns, type RoleRun } from './role-runs.ts';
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
  /** Why it did not do its work, in the words it left; absent when it left none. */
  why?: string;
}
/** What GET /api/live-index/roles answers: by the id of each role that is seen, and of each duty that is a look. */
export interface RoleTimes {
  roles: Record<string, LastDone>;
  duties: Record<string, LastDone>;
  /** F-256-T51: whether each role that has a figure reaches its purpose, by its id (src/role-purpose.ts). */
  purposes?: Record<string, RolePurpose>;
  /** With them: the owner has not confirmed their limits. */
  purposeLimits?: 'proposed';
  /** F-256-T44: the last runs of each role that leaves runs, newest first (src/role-runs.ts). */
  runs?: Record<string, RoleRun[]>;
  /** The places for coding jobs and reviews, and how many each takes now. */
  places?: PlacesView;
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
  /** The limits of a day of repairs (config.json). */
  limits?: RepairLimits;
  /** The projects a look must reach. */
  projects: readonly string[];
  /** Whether a project's history has this commit: a reading of one it does not have was made up. */
  commit(project: string, sha: string): boolean;
}
interface ReadingRow {
  project: string;
  kind: string;
  unread: string | null;
  since: string;
  at: string;
  main: string | null;
}
/** Read at night only: a day more before one that was not read is late. */
const NIGHTLY = new Set<string>(DUTIES.filter((d) => d.look === 'nightly').map((d) => d.id));

export const hasTable = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

/** The commits the readings name, for `RunFacts.commit`. */
export const readCommits = (db: DatabaseSync): { project: string; main: string }[] => [
  ...(hasTable(db, 'keeper_readings') && hasMain(db)
    ? (db.prepare('SELECT DISTINCT project, main FROM keeper_readings WHERE main IS NOT NULL').all() as never)
    : []),
  ...estimateCommits(db),
];
/** A base that did not look since its update has no such column. */
const hasMain = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM pragma_table_info('keeper_readings') WHERE name = 'main'").get() !== undefined;

export function readRoleTimes(db: DatabaseSync, { now, projects, commit, limits }: RunFacts): RoleTimes {
  // The tables of a base that never did the work do not exist.
  const has = (table: string) => hasTable(db, table);
  const iso = (ms: number) => new Date(ms).toISOString();
  const old = (at: string, ms: number) => now.getTime() - Date.parse(at) > ms;
  const readings = has('keeper_readings')
    ? (db
        .prepare(
          `SELECT project, kind, unread, since, at, ${hasMain(db) ? 'main' : 'NULL AS main'} FROM keeper_readings WHERE project NOT LIKE '%:%'`,
        )
        .all() as unknown as ReadingRow[])
    : [];
  const wrong = has('keeper_findings')
    ? (db.prepare("SELECT project, kind FROM keeper_findings WHERE project NOT LIKE '%:%'").all() as {
        project: string;
        kind: string;
      }[])
    : [];
  const real = (r: ReadingRow) => r.unread === null && r.main !== null && commit(r.project, r.main);
  const next = has('schedules')
    ? ((
        db.prepare("SELECT next_at FROM schedules WHERE id = ? AND state = 'on'").get(KEEPERS_SCHEDULE) as
          { next_at: string | null } | undefined
      )?.next_at ?? null)
    : null;

  /** What could not be read for longer than `within`: a try is no look, however new it is. */
  const failing = (
    rows: readonly { unread: string | null; since: string; kind?: string }[],
    within?: number,
  ): Partial<LastDone> => {
    if (within === undefined) return {};
    const due = (r: { since: string; kind?: string }) =>
      Date.parse(r.since) + (within + (r.kind && NIGHTLY.has(r.kind) ? 24 : 0)) * HOUR;
    const first = rows.filter((r) => r.unread !== null && due(r) < now.getTime()).sort((a, b) => due(a) - due(b))[0];
    return first ? { result: 'late', since: iso(due(first)), why: first.unread! } : {};
  };

  /** A look of every project, or of one: as old as the project read longest ago, so none speaks for the others. */
  const look = (kind: string | null, project: string | null, within?: number): LastDone => {
    const rows = readings.filter((r) => (!kind || r.kind === kind) && (!project || r.project === project));
    if (!rows.length) return NONE;
    // A duty of some projects only is not short of the others.
    const only = DUTIES.find((d) => d.id === kind)?.only;
    const asked = project ? [] : projects.filter((p) => !only || only.includes(p));
    const names = [...new Set([...asked, ...rows.map((r) => r.project)])];
    const newest = names.flatMap((name) => {
      const good = rows.filter((r) => r.project === name && real(r)).map((r) => r.at);
      return good.length ? [good.sort().at(-1)!] : [];
    });
    const found = wrong.filter((f) => (!kind || f.kind === kind) && (!project || f.project === project)).length;
    const at = newest.sort()[0] ?? rows.map((r) => r.at).sort()[0]!;
    const unproven = rows.some((r) => r.unread === null && !real(r));
    // A project is read only when everything that is looked at in it was: one kind never speaks for another.
    const unread = rows.filter((r) => !real(r));
    const missed = names.filter(
      (n) => !rows.some((r) => r.project === n) || unread.some((r) => r.project === n),
    ).length;
    const count = { read: names.length - missed, unread: missed, found };
    const late = within !== undefined && old(at, within * HOUR);
    const result = late ? 'late' : unproven ? 'unproven' : count.unread ? 'partly' : found ? 'found' : 'done';
    const since = late ? iso(Date.parse(at) + within * HOUR) : at;
    return { ...NONE, ...count, at, result, since, ...(late ? {} : failing(unread, within)) };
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

  /**
   * A keeper of what is no project (`base:NERV-11`): each reading counts by what it read, which is kept with the same time
   * (src/keeper-proofs.ts). As old as the one read longest ago.
   */
  const own = (prefix: string, schedule: string, within?: number): LastDone => {
    if (!has('keeper_readings') || !has('keeper_proofs')) return NONE;
    const like = `${prefix}%`;
    const rows = db
      .prepare(
        'SELECT r.at, r.unread, r.since, p.at IS NOT NULL AND p.at >= r.at AS proven FROM keeper_readings r LEFT JOIN keeper_proofs p ON p.project = r.project AND p.kind = r.kind WHERE r.project LIKE ? ORDER BY r.at',
      )
      .all(like) as { at: string; unread: string | null; since: string; proven: number }[];
    const hung = has('schedule_runs')
      ? (db
          .prepare("SELECT created FROM schedule_runs WHERE schedule_id = ? AND state = 'pending' AND created < ?")
          .get(schedule, iso(now.getTime() - STUCK_MS)) as { created: string } | undefined)
      : undefined;
    const at = rows[0]?.at ?? null;
    if (hung) return { ...NONE, at, result: 'stuck', since: hung.created };
    if (!at) return NONE;
    const unread = rows.filter((r) => r.unread !== null).length;
    const found = Number(
      db.prepare('SELECT count(*) AS n FROM keeper_findings WHERE project LIKE ?').get(like)?.['n'] ?? 0,
    );
    const late = within !== undefined && old(at, within * HOUR);
    const unproven = rows.some((r) => r.unread === null && !r.proven);
    const result = late ? 'late' : unproven ? 'unproven' : unread ? 'partly' : found ? 'found' : 'done';
    const since = late ? iso(Date.parse(at) + within * HOUR) : at;
    const failed = late ? {} : failing(rows, within);
    return { ...NONE, at, result, read: rows.length - unread, unread, found, since, ...failed };
  };

  /** F-256-T24: the look at the solution itself, as old as its older half; a finding counts from its first day. */
  const solution = (): LastDone => {
    if (!has('solution_looks')) return NONE;
    const rows = db.prepare('SELECT at, unread FROM solution_looks ORDER BY at').all() as {
      at: string;
      unread: string | null;
    }[];
    const at = rows[0]?.at;
    if (!at) return NONE;
    const { found, first } = db
      .prepare('SELECT count(*) AS found, min(since) AS first FROM solution_unowned')
      .get() as {
      found: number;
      first: string | null;
    };
    if (old(at, SOLUTION_LATE_HOURS * HOUR))
      return { ...NONE, at, found, result: 'late', since: iso(Date.parse(at) + SOLUTION_LATE_HOURS * HOUR) };
    const why = rows.find((r) => r.unread !== null)?.unread;
    if (why) return { ...NONE, at, found, result: rows.every((r) => r.unread) ? 'failed' : 'partly', since: at, why };
    return { ...NONE, at, found, result: found ? 'found' : 'done', since: first ?? at };
  };

  /** NERV's own checks on main: the CI run of the last commit is what shows them. */
  const checks = (within?: number): LastDone => {
    const ci = look('main-ci', OWN_PROJECT, within);
    return ci.result === 'found' ? { ...ci, result: 'failed' } : ci;
  };

  const records: Record<Extract<Evidence, { record: string }>['record'], (within?: number) => LastDone> = {
    looks: (within) => {
      const seen = { ...look(null, null, within), next };
      // F-256-T13: a finding that the round after a look left without an outcome.
      const open = has('keeper_outcomes')
        ? (db.prepare(WITHOUT_OUTCOME).get(iso(now.getTime() - OUTCOME_LATE_MS)) as { since: string | null }).since
        : null;
      if (seen.result !== 'found' && seen.result !== 'done') return seen;
      if (open) return { ...seen, result: 'partly', since: open };
      // What the round could not read: a second reader, a clone, GitHub. For a day it is partly done, then it is late.
      const missed = has('keeper_unread')
        ? (db.prepare('SELECT why,since FROM keeper_unread ORDER BY since,what LIMIT 1').get() as
            { why: string; since: string } | undefined)
        : undefined;
      return missed ? { ...seen, result: old(missed.since, 24 * HOUR) ? 'late' : 'partly', ...missed } : seen;
    },
    schedules: scheduler,
    machines: (within) => own('base:', 'nerv:machine-keeper', within),
    versions: (within) => own('unit:', 'nerv:updater', within),
    // The commit NERV found on the job's branch, and the files it changes.
    'coding-runs': () =>
      ended('coding_runs', "result = 'stopped'", "result = 'failed'", 'head IS NOT NULL AND files_changed > 0'),
    // Its looks say whether it goes on, and why not; the verdict, which NERV recorded itself for the reader it started and
    // which stands on the pull request, says whether that is real.
    'pr-reviews': (within = 1) => {
      const last = ended('pr_reviews', "state IN ('waiting', 'gone')", "state = 'failed'", 'posted IS NOT NULL');
      if (last.result === 'stuck') return last;
      const looks = has('pr_review_looks')
        ? (db.prepare('SELECT at, why, since FROM pr_review_looks WHERE id = 1').get() as
            { at: string | null; why: string | null; since: string | null } | undefined)
        : undefined;
      const at = looks ? looks.at : last.at;
      const why = (words: string | null | undefined) => (words ? { why: words } : {});
      const from = at ?? looks?.since;
      if (from && old(from, within * HOUR))
        return { ...NONE, at, result: 'late', since: iso(Date.parse(from) + within * HOUR), ...why(looks?.why) };
      const waits = has('pr_reviews')
        ? (db
            .prepare("SELECT asked, note FROM pr_reviews WHERE state = 'waiting' AND asked < ? ORDER BY asked LIMIT 1")
            .get(iso(now.getTime() - REVIEW_LATE_MS)) as { asked: string; note: string | null } | undefined)
        : undefined;
      if (waits)
        return {
          ...NONE,
          at,
          result: 'late',
          since: iso(Date.parse(waits.asked) + REVIEW_LATE_MS),
          ...why(waits.note),
        };
      if (!at) return NONE;
      if (last.result && last.result !== 'done') return { ...last, at };
      // The last look was not whole: what it left out is not done.
      if (looks?.why) return { ...NONE, at, result: 'partly', since: looks.since, why: looks.why };
      return { ...NONE, at, result: 'done', since: at };
    },
    // NERV writes the receipt, not the program that ran.
    'eva-jobs': () =>
      ended('eva_jobs', "state = 'cancelled'", "state NOT IN ('completed', 'reconciled')", "state <> 'running'"),
    // F-192-T06: its rounds say when; its proof is the merge commit of each landing, which main holds.
    landings: (within) => {
      const all = has('landing_rounds') && has('landings') ? new LandingRounds(db).view(now) : [];
      const at = all.flatMap((p) => p.last ?? []).sort()[0] ?? null;
      const stuck = all.find((p) => p.state === 'stuck');
      if (!at && !stuck) return NONE;
      const unread = all.filter((p) => p.state === 'unread').length;
      const found = all.flatMap((p) => landingFindings(p, now)).length;
      const late = at !== null && within !== undefined && old(at, within * HOUR);
      const result = stuck
        ? 'stuck'
        : late
          ? 'late'
          : all.some((p) => p.unproved.length)
            ? 'unproven'
            : unread
              ? 'partly'
              : !all.some((p) => p.landed.some((l) => l.proved))
                ? null // nothing landed yet: not known
                : found
                  ? 'found'
                  : 'done';
      const count = { read: all.length - unread, unread, found };
      const wrong = all.map((p) => ({ unread: p.unread && p.why, since: p.unread ?? '' }));
      const failed = stuck ? {} : failing(wrong, within);
      const why = stuck?.why ? { why: stuck.why } : {};
      return { ...NONE, ...count, at, result, since: stuck?.since ?? at, ...why, ...failed };
    },
    // F-256-T17: the proposals themselves; one that names nothing shows nothing.
    plans: (within = LATE_PLAN_HOURS) => {
      const row = has('plans')
        ? (db
            .prepare("SELECT at, json_array_length(plan,'$.next') + json_array_length(plan,'$.look') AS n FROM plans")
            .get() as { at: string; n: number } | undefined)
        : undefined;
      // Its last try, when it was not whole: a plan made without a part, or none.
      const look = has('plan_looks')
        ? (db.prepare('SELECT at,why AS unread,since FROM plan_looks WHERE why IS NOT NULL').get() as
            { at: string; unread: string; since: string } | undefined)
        : undefined;
      const missed = look ? { why: look.unread, ...failing([look], within) } : {};
      if (!row) return look ? { ...NONE, at: look.at, result: 'partly', since: look.since, ...missed } : NONE;
      const late = old(row.at, within * HOUR);
      const since = late ? iso(Date.parse(row.at) + within * HOUR) : (look?.since ?? row.at);
      const result = late ? 'late' : look ? 'partly' : row.n ? 'done' : 'unproven';
      return { ...NONE, at: row.at, result, since, ...missed };
    },
    // The notes it wrote, with what GitHub showed (src/research-state.ts).
    research: () => ({ ...NONE, ...researchState(db, now) }),
    // The proposal it left, made from commits the clones have (src/estimate-state.ts).
    'new-hours': () => ({ ...NONE, ...estimateState(db, now, commit) }),
    // F-256-T30: the look from outside NERV keeps its own run; it is late when it stopped, or when it saw NERV silent.
    'silent-look': (within = LOOKS_FROM_OUTSIDE_HOURS) => {
      const row = has('silent_looks')
        ? (db.prepare('SELECT at, silent, last FROM silent_looks WHERE id = 1').get() as
            { at: string; silent: number; last: string | null } | undefined)
        : undefined;
      if (!row) return NONE;
      if (old(row.at, within * HOUR))
        return { ...NONE, at: row.at, result: 'late', since: iso(Date.parse(row.at) + within * HOUR) };
      if (row.silent)
        return {
          ...NONE,
          at: row.at,
          result: 'late',
          since: row.last ? iso(Date.parse(row.last) + SILENT_MS) : row.at,
          why: SILENT_WHY,
        };
      return { ...NONE, at: row.at, result: 'done', since: row.at };
    },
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
    if ('check' in evidence) return checks(within);
    if ('duty' in evidence) return { ...look(evidence.duty, evidence.project ?? null, within), next: null };
    return records[evidence.record](within);
  };
  return {
    places: placesView(db, limits, now),
    roles: Object.fromEntries(ROLES.flatMap((r) => (r.seen ? [[r.id, last(r.seen)]] : []))),
    duties: Object.fromEntries(
      DUTIES.flatMap((d) => (d.look ? [[d.id, d.look === 'daily' ? solution() : look(d.id, null)]] : [])),
    ),
    // F-256-T44: the last runs of a role that leaves runs, with what each concluded.
    runs: Object.fromEntries(
      ROLES.flatMap((r) => {
        const evidence = r.seen?.evidence;
        const record = evidence && 'record' in evidence ? evidence.record : undefined;
        return record === 'coding-runs' || record === 'pr-reviews' || record === 'eva-jobs'
          ? [[r.id, readRoleRuns(db, record)]]
          : [];
      }),
    ),
  };
}

/** It looks once a day; a Mac that slept through the night gets half a day more. */
const SOLUTION_LATE_HOURS = 36;
const LATE_PLAN_HOURS = 3;
/** The timer that runs the look outside NERV fires every hour; one may be missed. */
const LOOKS_FROM_OUTSIDE_HOURS = 3;
/** The round that gives the outcomes comes right after the look. */
const OUTCOME_LATE_MS = 2 * HOUR;
const WITHOUT_OUTCOME =
  'SELECT min(f.since) AS since FROM keeper_findings f LEFT JOIN keeper_outcomes o ON o.project = f.project AND ' +
  "o.kind = f.kind AND o.subject = f.subject AND o.cleared IS NULL WHERE o.project IS NULL AND f.project NOT LIKE '%:%' AND f.since < ?";
const NOT_BROUGHT =
  "SELECT min(at) AS since FROM keeper_outcomes WHERE outcome = 'owner' AND told IS NULL AND cleared IS NULL AND at < ?";

/** The project whose CI runs the tests of NERV's own checks. */
const OWN_PROJECT = 'nerv';
