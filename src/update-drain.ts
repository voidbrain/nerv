import type { DatabaseSync } from 'node:sqlite';
import { CODING_JOB_TIMEOUT_MS } from './coding-job-runner.ts';
import { formatDate } from './dates.ts';
import { activeDrain, clearDrain, drainUpdating, requestDrain } from './eva-jobs.ts';

/**
 * F-226: the updater drains NERV instead of refusing while coding jobs run (owner 2026-12-14). It takes the drain, so
 * no new job begins, waits for the running ones (each ends by its time limit) and keeps the drain until the update is
 * done. It never stops a job: past the time bound, or when the owner cancels the drain, it gives up and changes nothing.
 */

/** Time for a job that reached its limit to settle its receipt, on top of the limit itself. */
export const DRAIN_GRACE_MS = 5 * 60_000;
const POLL_MS = 15_000;

export interface DrainWait {
  /** The running jobs, by id. */
  jobs: string[];
  /** ISO time: the latest the drain waits, when the last job's time limit and the grace have passed. */
  until: string;
}

export type Drained = { ok: true; release: () => void } | { ok: false; reasons: string[]; recovery: string[] };

/** What the terminal prints and the Health page shows as the updater's step while it waits. */
export const drainingLine = (w: DrainWait): string =>
  `Draining for update: no new coding job starts; waiting for ${w.jobs.join(', ')} until ` +
  `${formatDate(w.until, 'en').time} at the latest. \`nerv update --cancel-drain\` cancels.`;

const cancelled: Drained = {
  ok: false,
  reasons: ['The drain was cancelled (nerv update --cancel-drain); NERV starts coding jobs again.'],
  recovery: ['Run nerv update again when you want to update.'],
};

/** The jobs still marked running; a database where no job ever ran has no table yet. */
function runningJobs(db: DatabaseSync): { id: string; started: string }[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eva_jobs'").get()) return [];
  return db.prepare("SELECT id,started FROM eva_jobs WHERE state='running' ORDER BY started").all() as {
    id: string;
    started: string;
  }[];
}

/** Opens the live database for each read or write and closes it at once: the update stops and backs up that file. */
function using<T>(open: () => DatabaseSync, work: (db: DatabaseSync) => T): T {
  const db = open();
  try {
    return work(db);
  } finally {
    db.close();
  }
}

export async function drainForUpdate(options: {
  open: () => DatabaseSync;
  /** Called on every poll while jobs run (the step on the Health page must not fall silent). */
  onWait?: (w: DrainWait) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}): Promise<Drained> {
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const release = () => void using(options.open, (db) => clearDrain(db, process.pid));
  let since: number;
  try {
    since = Date.parse(using(options.open, (db) => requestDrain(db, 'update', now())).started);
  } catch (error) {
    return {
      ok: false,
      reasons: [error instanceof Error ? error.message : String(error)],
      recovery: ['Run nerv update again once the other update has finished.'],
    };
  }
  try {
    return await wait(options.open, options.onWait, sleep, now, release, since);
  } catch (error) {
    release();
    throw error;
  }
}

async function wait(
  open: () => DatabaseSync,
  onWait: ((w: DrainWait) => void) | undefined,
  sleep: (ms: number) => Promise<void>,
  now: () => Date,
  release: () => void,
  since: number,
): Promise<Drained> {
  for (;;) {
    const state = using(open, (db) => ({
      mine: activeDrain(db)?.owner === process.pid,
      jobs: runningJobs(db),
    }));
    if (!state.mine) return cancelled;
    if (!state.jobs.length) {
      const phase = using(open, (db) => drainUpdating(db));
      if (phase === 'updating') return { ok: true, release };
      if (phase === 'jobs') continue;
      return cancelled;
    }
    // No job begins after the drain started, unless the running service predates the gate: the bound never moves past
    // the drain's start, so such jobs cannot extend the wait.
    const until = new Date(
      Math.min(since, Math.max(...state.jobs.map((j) => Date.parse(j.started)))) +
        CODING_JOB_TIMEOUT_MS +
        DRAIN_GRACE_MS,
    ).toISOString();
    const ids = state.jobs.map((j) => j.id);
    if (now().toISOString() > until) {
      release();
      return {
        ok: false,
        reasons: [
          `Coding jobs still marked running past their time limit: ${ids.join(', ')}. The update never stops agent work, so it gives up; NERV starts coding jobs again.`,
        ],
        recovery: [
          '`nerv eva jobs` lists them and marks one whose runner stopped as interrupted; run nerv update again once none runs.',
        ],
      };
    }
    onWait?.({ jobs: ids, until });
    await sleep(POLL_MS);
  }
}
