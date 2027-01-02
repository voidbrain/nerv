/**
 * F-256-T13, F-192-T06, F-256-T18, F-192-T04: who works on what now, from NERV's own records, and who may not beside
 * them. A pull request has one of them at a time: the lander, a reader or a keeper's repair. In one project a repair, the
 * lander and an update never run together; a reader changes nothing, so only an update of what it reads waits for it.
 * Coding jobs and readers share one number of places. Each of them asks here just before it starts. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { codingJobsRunning, NO_PLACE, placesTaken, readersRunning } from './places.ts';
import type { RepairLimits, Switches } from './config-switches.ts';
import { MAX_CODING_JOBS, type JobWait } from './job-rules.ts';
import { lookDay, repairDay, repairsOff, type LookDay, type RepairDay } from './repair-day.ts';

export type Worker = 'repair' | 'lander' | 'reviewer' | 'updater';
export interface AtWork {
  who: Worker;
  repo: string;
  /** Null: the whole project, or a repair of no pull request. */
  pr: number | null;
}

/** The updater looks every hour; two looks may be missed. */
const UPDATER_READS_MS = 3 * 60 * 60_000;

/** At most this many repairs at once, one a project: the owner's own work goes on beside them. */
export const REPAIRS_AT_ONCE = 3;
/** Readers at once. */
export const REVIEWS_AT_ONCE = 2;
/** An update that says no end by then is stuck, and holds nobody. */
const UPDATE_MS = 2 * 60 * 60_000;
/** The step of a keeper's repair, in a queue or in a job's name. */
export const REPAIR_STEP = /^(?:[a-z0-9][a-z0-9-]*:)?K-(\d+)-T\d+$/;

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

/** The pull request a repair is for; null when it is for something else. */
function prOf(db: DatabaseSync, step: string): number | null {
  const n = REPAIR_STEP.exec(step)?.[1];
  if (!n || !has(db, 'keeper_outcomes')) return null;
  const row = db
    .prepare("SELECT subject FROM keeper_outcomes WHERE repair=? AND kind='idle-prs' AND cleared IS NULL")
    .get(Number(n)) as { subject: string } | undefined;
  return row ? prNumber(row.subject) : null;
}
/** `#7` as a number. */
export const prNumber = (subject: string): number | null => Number(/^#(\d+)$/.exec(subject)?.[1]) || null;

export function atWork(db: DatabaseSync, now = new Date()): AtWork[] {
  const repairs = codingJobsRunning(db)
    .filter((j) => j.step && REPAIR_STEP.test(j.step))
    .map((j): AtWork => ({ who: 'repair', repo: j.repo, pr: prOf(db, j.step!) }));
  const landers = has(db, 'landing_runs')
    ? (
        db.prepare('SELECT repo,prs FROM landing_runs WHERE ended IS NULL AND due>=?').all(now.toISOString()) as {
          repo: string;
          prs: string;
        }[]
      ).flatMap((r) => (JSON.parse(r.prs) as number[]).map((pr): AtWork => ({ who: 'lander', repo: r.repo, pr })))
    : [];
  const readers = readersRunning(db, now).map(({ repo, pr }): AtWork => ({ who: 'reviewer', repo, pr }));
  const updates =
    has(db, 'updater_runs') && db.prepare("SELECT 1 FROM pragma_table_info('updater_runs') WHERE name='project'").get()
      ? (
          db
            .prepare('SELECT DISTINCT project AS repo FROM updater_runs WHERE ended IS NULL AND project>? AND at>=?')
            .all('', new Date(now.getTime() - UPDATE_MS).toISOString()) as { repo: string }[]
        ).map(({ repo }): AtWork => ({ who: 'updater', repo, pr: null }))
      : [];
  return [...repairs, ...landers, ...readers, ...updates];
}

/** Who keeps `me` from starting, or null. */
export function clash(db: DatabaseSync, me: AtWork, now = new Date()): AtWork | null {
  const reads = (w: Worker) => w === 'reviewer';
  return (
    atWork(db, now).find(
      (o) =>
        o.repo === me.repo &&
        ((o.pr !== null && o.pr === me.pr && o.who !== me.who) ||
          (o.who !== me.who && !reads(o.who) && !reads(me.who)) ||
          (o.who === 'updater' && reads(me.who)) ||
          (me.who === 'updater' && reads(o.who))),
    ) ?? null
  );
}

/** Why the job of a repair does not start now; null for any other step. */
export function repairClash(db: DatabaseSync, repo: string, step: string | null | undefined): AtWork | null {
  if (!step || !REPAIR_STEP.test(step)) return null;
  const pr = prOf(db, step);
  return clash(db, { who: 'repair', repo, pr }) ?? (pr !== null ? givenToLander(db, repo, pr) : null);
}
/** The same as what a queue says, with the switch and the limit of a day; null for any other step. */
export function repairWait(
  db: DatabaseSync,
  repo: string,
  step: string | null | undefined,
  limits: Switches,
): JobWait | null {
  if (!step || !REPAIR_STEP.test(step)) return null;
  if (repairsOff(db, limits)) return { cause: 'repair-off', repo };
  const by = repairClash(db, repo, step);
  if (by) return { cause: 'at-work', repo, by };
  if (heldNow(db, step)) return { cause: 'repair-held', repo };
  const day = repairDay(db, limits);
  if (day.full) return { cause: 'repair-day', repo, day };
  const looks = isLook(db, step) ? lookDay(db) : null;
  return looks && looks.ran >= looks.limit ? { cause: 'repair-day', repo, day, looks } : null;
}
const isLook = (db: DatabaseSync, step: string): boolean =>
  has(db, 'keeper_repairs') &&
  db.prepare("SELECT 1 FROM keeper_repairs WHERE n=? AND kind='late-looks'").get(Number(REPAIR_STEP.exec(step)![1])) !==
    undefined;
/** Somebody has all that a repair is for in hand: by the keepers' last look, or by what GitHub said since. */
function heldNow(db: DatabaseSync, step: string): boolean {
  const n = Number(REPAIR_STEP.exec(step)![1]);
  if (!has(db, 'keeper_evidence') || !has(db, 'keeper_outcomes')) return false;
  if (db.prepare('SELECT 1 FROM keeper_evidence WHERE repair=? AND held IS NOT NULL').get(n)) return true;
  const look = db
    .prepare(
      `SELECT count(*) AS n,coalesce(sum(f.held),0) AS held FROM keeper_outcomes o JOIN keeper_findings f
        USING(project,kind,subject) WHERE o.repair=? AND o.cleared IS NULL`,
    )
    .get(n) as { n: number; held: number };
  return look.n > 0 && look.n === look.held;
}
/** B-651-T03: what Dependabot has of a repair that a queue holds, as its reason; null for any other step. */
export function dependabotTook(db: DatabaseSync, step: string): string | null {
  const n = REPAIR_STEP.exec(step)?.[1];
  if (!n || !has(db, 'keeper_evidence') || !has(db, 'keeper_repairs')) return null;
  const row = db
    .prepare(
      "SELECT e.held FROM keeper_evidence e JOIN keeper_repairs r ON r.n=e.repair WHERE r.n=? AND r.kind='security-alerts'",
    )
    .get(Number(n)) as { held: string | null } | undefined;
  return row?.held ?? null;
}
/** A pull request the lander has in its line is the lander's, though it does not run yet. */
function givenToLander(db: DatabaseSync, repo: string, pr: number): AtWork | null {
  const row =
    has(db, 'landings') &&
    db.prepare("SELECT 1 FROM landings WHERE repo=? AND pr=? AND state IN ('waiting','running')").get(repo, pr);
  return row ? { who: 'lander', repo, pr } : null;
}

/**
 * The updater answers for a service: it read it in the last hours and its last update did not fail. What it waits for (the
 * owner's yes, running work) is said by its own look; only a failed update is work for a repair.
 */
export function updaterHas(db: DatabaseSync, project: string, now = new Date()): boolean {
  if (!has(db, 'keeper_readings') || !has(db, 'updater_runs')) return false;
  const read = db
    .prepare('SELECT 1 FROM keeper_readings WHERE project=? AND unread IS NULL AND at>?')
    .get(`unit:${project}`, new Date(now.getTime() - UPDATER_READS_MS).toISOString());
  const last = db.prepare('SELECT state FROM updater_runs WHERE unit=? ORDER BY id DESC LIMIT 1').get(project);
  return !!read && last?.['state'] !== 'failed' && last?.['state'] !== 'back';
}

/** Why a pull request is not read now: somebody has it, or no place is free. */
export function reviewRoom(db: DatabaseSync, repo: string, pr: number, now = new Date()): string | null {
  const other = clash(db, { who: 'reviewer', repo, pr }, now);
  if (other) return atWorkText(other);
  return placesTaken(db, now) >= MAX_CODING_JOBS ? NO_PLACE : null;
}

/** What each does, in words that end a sentence. */
export const atWorkText = ({ who, repo, pr }: AtWork): string =>
  ({
    repair: `a repair works in ${repo}${pr ? ` on #${pr}` : ''}`,
    lander: `the lander works in ${repo}${pr ? ` on #${pr}` : ''}`,
    reviewer: `${repo}${pr ? `#${pr}` : ''} is being read`,
    updater: `${repo} is being updated`,
  })[who];

/**
 * The open pull requests of a project that somebody has or that wait for the owner: nothing about them is a finding.
 * A review that asks for changes is over: its pull request is nobody's until it is repaired.
 */
export function takenPrs(db: DatabaseSync, repo: string, now = new Date()): Set<number> {
  const rows = (table: string, sql: string, ...values: string[]) =>
    has(db, table) ? (db.prepare(sql).all(...values) as { pr: number }[]).map((r) => Number(r.pr)) : [];
  return new Set([
    ...atWork(db, now).flatMap((w) => (w.repo === repo && w.pr !== null ? [w.pr] : [])),
    ...rows('landings', "SELECT pr FROM landings WHERE repo=? AND state IN ('waiting','running')", repo),
    // The newest review of each: asked for, running, given up (the reviewer says so), or approved and waiting for him.
    ...rows(
      'pr_reviews',
      `SELECT pr FROM pr_reviews r WHERE repo=? AND id=(SELECT max(id) FROM pr_reviews WHERE repo=r.repo AND pr=r.pr AND state<>'gone')
         AND (state IN ('waiting','running','failed') OR (state='approved' AND note IS NOT NULL))`,
      repo,
    ),
    // A card about it that he has not answered.
    ...rows(
      'approvals',
      `SELECT json_extract(a.args,'$.pr') AS pr FROM approvals p JOIN actions a ON a.id=p.action_id
        WHERE p.decision IS NULL AND p.expires>? AND json_extract(a.args,'$.pr') IS NOT NULL
          AND coalesce(json_extract(a.args,'$.repo'),json_extract(a.args,'$.repoId'))=?`,
      now.toISOString(),
      repo,
    ),
  ]);
}

/** The pull requests whose newest review asks for changes, each with when it ended. */
export function changesAsked(db: DatabaseSync, repo: string): Map<number, string> {
  if (!has(db, 'pr_reviews')) return new Map();
  const rows = db
    .prepare(
      `SELECT pr,ended FROM pr_reviews r WHERE repo=? AND state='changes' AND id=(SELECT max(id) FROM pr_reviews
        WHERE repo=r.repo AND pr=r.pr AND state<>'gone')`,
    )
    .all(repo) as { pr: number; ended: string }[];
  return new Map(rows.map((r) => [r.pr, r.ended]));
}

/** F-239-T06 and the readers: the places taken now, for the owner's page. */
export interface PlacesView {
  limit: number;
  jobs: number;
  repairs: number;
  repairLimit: number;
  reviews: number;
  reviewLimit: number;
  /** The repairs of the last 24 hours and their limits. */
  day: RepairDay;
  /** Those of them that are late looks at built steps; absent in an older answer. */
  looks?: LookDay;
}
export function placesView(db: DatabaseSync, limits: RepairLimits = {}, now = new Date()): PlacesView {
  const jobs = codingJobsRunning(db);
  return {
    limit: MAX_CODING_JOBS,
    jobs: jobs.length,
    repairs: jobs.filter((j) => j.step && REPAIR_STEP.test(j.step)).length,
    repairLimit: REPAIRS_AT_ONCE,
    reviews: readersRunning(db, now).length,
    reviewLimit: REVIEWS_AT_ONCE,
    day: repairDay(db, limits, now),
    looks: lookDay(db, now),
  };
}

/** F-256-T78: the steps a queue's batch holds and has not ended. */
export const queuedSteps = (db: DatabaseSync): Set<string> =>
  new Set(
    has(db, 'queue_steps')
      ? (db.prepare("SELECT step FROM queue_steps WHERE state='open'").all() as { step: string }[]).map((r) => r.step)
      : [],
  );
