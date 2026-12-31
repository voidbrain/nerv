/**
 * F-185-T67: what the queues did already, and what of it is work again: the late sweep (src/queue-sweep.ts) read on main
 * that a pull request merged and left a part of its step. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { queueName } from './queue-runs.ts';
import { LEFT } from './queue-sweep.ts';

/** A step done this often since then is held all the same: its jobs do not make what is left less. */
const TRIES = 3;

/** The done steps, each as `step pr`, whose rest is free again. */
export const restsFree = (db: DatabaseSync, since: string): ReadonlySet<string> =>
  new Set(
    (
      db
        .prepare(
          "SELECT l.step, l.pr FROM queue_late_sweeps l WHERE l.verdict = 'wait' AND l.reason LIKE ? AND " +
            "(SELECT count(*) FROM queue_steps s WHERE s.step = l.step AND s.state = 'done' AND s.updated >= ?) < ?",
        )
        .all(`${LEFT}%`, since, TRIES) as { step: string; pr: number | null }[]
    ).map((r) => `${r.step} ${r.pr}`),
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
