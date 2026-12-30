/**
 * F-256-T18: the landers and the reviews at work, which an update of NERV waits for as it does for the coding jobs
 * (src/update-drain.ts): stopping NERV ends both. While it waits none starts. A lander counts while the process NERV
 * started lives, a review while it is inside its limit. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { processSays } from './lander-leftover.ts';
import { reviewStand, type ReviewRow } from './pr-reviews.ts';

/** Whether an id of what an update waits for is one of these, and no coding job. */
export const isHelper = (id: string): boolean => /^the (?:lander|review) of /.test(id);

export function liveHelpers(db: DatabaseSync, now = new Date()): { id: string; started: string }[] {
  const has = (table: string) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;
  const landers = has('landing_runs')
    ? (db.prepare('SELECT repo,pid,born FROM landing_runs WHERE ended IS NULL ORDER BY repo').all() as {
        repo: string;
        pid: number | null;
        born: string | null;
      }[])
    : [];
  const reviews = has('pr_reviews')
    ? (db.prepare("SELECT repo,pr,state,asked,started FROM pr_reviews WHERE state='running' ORDER BY id").all() as Pick<
        ReviewRow,
        'repo' | 'pr' | 'state' | 'asked' | 'started'
      >[])
    : [];
  // A lander may work for hours: the wait is counted from its own start, not from the lander's.
  const started = now.toISOString();
  return [
    ...landers
      .filter((r) => r.pid && r.born && processSays(r.pid)?.born === r.born)
      .map((r) => ({ id: `the lander of ${r.repo}`, started })),
    ...reviews
      .filter((r) => reviewStand(r, now) === 'running')
      .map((r) => ({ id: `the review of ${r.repo}#${r.pr}`, started })),
  ];
}
