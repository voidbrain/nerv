/**
 * F-239-T06, F-192-T04: the places for model work on this machine, over all projects: a coding job takes one, and so does
 * a reader of a pull request. A review that only waits for a place gets the next one, or the queues would take each one
 * that becomes free. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { reviewStand, type ReviewRow } from './pr-reviews.ts';

/** What the reviews write as the reason of one that waits for a place only. */
export const NO_PLACE = 'every place for coding jobs and reviews is taken';

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

/** The coding jobs that hold a place, in every repository together (running, or uncertain and not reconciled). */
export function codingJobsRunning(db: DatabaseSync): { repo: string; step: string | null }[] {
  if (!has(db, 'eva_jobs')) return [];
  const rows = db
    .prepare("SELECT id,lock_key FROM eva_jobs WHERE lock_key LIKE 'coding:%' AND state IN ('running','uncertain')")
    .all() as { id: string; lock_key: string }[];
  return rows.map((r) => ({
    repo: r.lock_key.slice('coding:'.length),
    // `coding-<job>`, with the run after it once the job goes on.
    step: /^coding-([a-z]+-\d+-t\d+)-[0-9a-f]{8}(?:-|$)/.exec(r.id)?.[1]?.toUpperCase() ?? null,
  }));
}

/** The reviews that a reader is at, inside its limit. */
export function readersRunning(db: DatabaseSync, now = new Date()): { repo: string; pr: number }[] {
  if (!has(db, 'pr_reviews')) return [];
  const rows = db.prepare("SELECT repo,pr,state,asked,started FROM pr_reviews WHERE state='running'").all();
  return (rows as unknown as ReviewRow[]).filter((r) => reviewStand(r, now) === 'running');
}

export const placesTaken = (db: DatabaseSync, now = new Date()): number =>
  codingJobsRunning(db).length + readersRunning(db, now).length;

/**
 * The places taken as a coding job must see them: one is kept for a review that waits for nothing else,
 * unless the last look could not take place: then no review starts.
 */
export function placesForJobs(db: DatabaseSync, now = new Date()): number {
  const readers = readersRunning(db, now).length;
  const waits =
    !readers &&
    has(db, 'pr_reviews') &&
    db.prepare("SELECT 1 FROM pr_reviews WHERE state='waiting' AND note=?").get(NO_PLACE) &&
    !(has(db, 'pr_review_looks') && db.prepare('SELECT 1 FROM pr_review_looks WHERE why IS NOT NULL').get());
  return codingJobsRunning(db).length + readers + (waits ? 1 : 0);
}
