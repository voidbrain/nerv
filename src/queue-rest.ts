/**
 * F-185-T67: what the queues did already, and what of it is work again: the late sweep (src/queue-sweep.ts) read on main
 * that a pull request merged and left a part of its step. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { queueName } from './queue-runs.ts';
import { LEFT } from './queue-sweep.ts';

/** A step done this often since then is held all the same: its jobs do not make what is left less. */
const TRIES = 3;

/** `newest`: of each step the row it was last marked done in, in any queue, with how often it was since `?1`. */
const NEWEST =
  'WITH done AS (SELECT queue, batch, step, pr, updated, sum(updated >= ?1) OVER (PARTITION BY step) AS times, ' +
  'row_number() OVER (PARTITION BY step ORDER BY updated DESC, rowid DESC) AS place ' +
  "FROM queue_steps WHERE state = 'done'), newest AS (SELECT * FROM done WHERE place = 1) ";

/** What `QueueStore.lateSweepDue` gives: done after `since`, last swept until `before`. */
export const lateDue = (
  db: DatabaseSync,
  since: string,
  before: string,
  limit: number,
): { step: string; pr: number }[] =>
  (
    db
      .prepare(
        `${NEWEST}SELECT s.step, s.pr, COALESCE(l.checked, c.sweep_updated) AS last FROM newest s ` +
          'JOIN queue_closings c ON c.queue = s.queue AND c.batch = s.batch ' +
          'LEFT JOIN queue_late_sweeps l ON l.step = s.step ' +
          "WHERE s.pr IS NOT NULL AND s.updated >= ?1 AND c.sweep != 'open' " +
          "AND (l.step IS NULL OR l.verdict = 'wait') AND last <= ?2 ORDER BY last, s.step LIMIT ?3",
      )
      .all(since, before, limit) as { step: string; pr: number }[]
  ).map(({ step, pr }) => ({ step, pr }));

/** The steps whose rest is free again: the newest pull request left a part, so no older one holds the step either. */
export const restsFree = (db: DatabaseSync, since: string): ReadonlySet<string> =>
  new Set(
    (
      db
        .prepare(
          `${NEWEST}SELECT s.step FROM newest s JOIN queue_late_sweeps l ON l.step = s.step AND l.pr = s.pr ` +
            "WHERE l.verdict = 'wait' AND l.reason LIKE ?2 AND s.times < ?3",
        )
        .all(since, `${LEFT}%`, TRIES) as { step: string }[]
    ).map((r) => r.step),
  );

/** B-445-T09: the steps this queue itself did, each with where it was taken; not those in `free`. */
export const doneByQueue = (db: DatabaseSync, queue: number, free: ReadonlySet<string>): Map<string, string> =>
  new Map(
    (
      db
        .prepare("SELECT batch, step, pr FROM queue_steps WHERE queue = ? AND state = 'done' ORDER BY batch")
        .all(queue) as { batch: number; step: string; pr: number | null }[]
    )
      .filter((r) => !free.has(r.step))
      .map((r) => [
        r.step,
        `taken by ${queueName(queue)} batch ${r.batch}${r.pr === null ? ' (done)' : `, PR #${r.pr}`}`,
      ]),
  );
