import type { DatabaseSync } from 'node:sqlite';
import { branchStep } from './coding-job.ts';
import { waitingJobCards, type WaitingJobCard } from './step-taken.ts';

/**
 * B-516-T08 (docs/design/B-516-T08.md): the one rule that keeps a finished job's step from starting again. A row is
 * written in the transaction that frees the repository's lock (src/eva-jobs.ts) and holds the step until it ends. Its
 * Open PR card says how far the work is; the row itself keeps only what no card can say.
 */
export const STEP_HOLDS_SCHEMA = `CREATE TABLE IF NOT EXISTS step_holds(job_id TEXT PRIMARY KEY, step TEXT NOT NULL,
  since TEXT NOT NULL, pr INTEGER, ended TEXT, why TEXT);`;

/** Why a hold ended: a fixed code, never an error's words (they can carry a path or GitHub's text). */
export type HoldEnd =
  | 'rejected'
  | 'expired'
  | 'no-commit'
  | 'branch-gone'
  // B-516-T08: GitHub shows a PR for the step; the job's PR was closed; the step is done; the owner let it go.
  | 'pr'
  | 'pr-closed'
  | 'done'
  | 'released';

/** The step a job did, as repo:ID, and the job whose branch has the work. */
export interface JobHold {
  jobId: string;
  step: string;
  /** When the run's work was done, when that is before its lock is freed: its card is made in between. */
  since?: Date;
}

/**
 * How far a held step's work is: its job ended and no card is there yet, the card waits for the owner, the push runs,
 * the push failed, the job ran again and nothing opened a PR for the new work, or the PR was opened.
 */
export type HoldState = 'ending' | 'card' | 'opening' | 'failed' | 'unopened' | 'open';

/** The states in which only GitHub, the job's branch or the owner ends a hold. */
export const noPr = (h: StepHold): boolean => h.state === 'failed' || h.state === 'unopened';

export interface StepHold {
  job: string;
  state: HoldState;
  since: string;
  /** The card that waits (state `card`). */
  approval?: string;
  /** The job ran on another base, so its branch is there: this one can neither open the PR nor try again. */
  away?: true;
  /** The PR the push opened, when its number is known (state `open`). */
  pr?: number;
}

/** How long an ended row is kept, to say why its step was free again. */
const KEEP_ENDED_MS = 7 * 24 * 3_600_000;
/** A job takes seconds from its end to its card; after this long the card is missing. */
const ENDING_LIMIT_MS = 60_000;

/** Whether the card of a finished job should be there by now. */
export const cardMissing = (h: StepHold, now: Date): boolean =>
  h.state === 'ending' && now.getTime() - Date.parse(h.since) > ENDING_LIMIT_MS;

/** The hold of a run of a coding job on a step; none for a job on no step. A run's suffix is not part of its branch. */
export function jobHold(repo: string, runId: string): JobHold | undefined {
  const jobId = runId.replace(/(-[cpr][0-9a-f]{4})+$/, '');
  const step = branchStep(`coding/${jobId}`);
  return step ? { jobId, step: `${repo}:${step}` } : undefined;
}

/** Holds the step from now on; a new run of the same job holds it again. */
export function holdStep(db: DatabaseSync, { jobId, step, since }: JobHold, now = new Date()): void {
  db.prepare(
    'INSERT INTO step_holds(job_id, step, since) VALUES(?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET since = excluded.since, pr = NULL, ended = NULL, why = NULL',
  ).run(jobId, step, (since ?? now).toISOString());
}

/** As holdStep, for a card that waits: a row still open, as a run that ended meanwhile writes it, stays as it is. */
function fillHold(db: DatabaseSync, { jobId, step }: JobHold, since: string): void {
  db.prepare(
    'INSERT INTO step_holds(job_id, step, since) VALUES(?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET since = excluded.since, pr = NULL, ended = NULL, why = NULL WHERE ended IS NOT NULL',
  ).run(jobId, step, since);
}

interface NewestRun {
  state: string;
  started: string;
  ended: string | null;
}

/** The newest run of a coding job on this base; undefined when it never ran here. */
export function newestRun(db: DatabaseSync, jobId: string): NewestRun | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'eva_jobs'").get()) return undefined;
  return db
    .prepare(
      "SELECT state, started, ended FROM eva_jobs WHERE id = ? OR id GLOB ? || '-[cpr]*' ORDER BY started DESC LIMIT 1",
    )
    .get(`coding-${jobId}`, `coding-${jobId}`) as NewestRun | undefined;
}

export function endHold(db: DatabaseSync, jobId: string, why: HoldEnd, now = new Date()): void {
  db.prepare('UPDATE step_holds SET ended = ?, why = ? WHERE job_id = ? AND ended IS NULL').run(
    now.toISOString(),
    why,
    jobId,
  );
}

/** The PR a push opened on the job's branch. */
export function holdPr(db: DatabaseSync, jobId: string, pr: number): void {
  db.prepare('UPDATE step_holds SET pr = ? WHERE job_id = ?').run(pr, jobId);
}

interface CardRow {
  id: string;
  created: string;
  decision: string | null;
  decided: string | null;
  expires: string;
  onPr: string | null;
  done: number;
}

/**
 * The state of the work on the job's branch, from its newest Open PR card; or why that card ended the hold. `opening`:
 * the approved card's push may still run (waitingJobCards says until when); after that, without a result, it failed.
 */
function cardState(
  db: DatabaseSync,
  { job, since }: { job: string; since: string },
  opening: boolean,
  now: Date,
): Partial<StepHold> | HoldEnd {
  const card = db
    .prepare(
      `SELECT a.id, x.created, a.decision, a.decided, a.expires, json_extract(x.args, '$.existingPrUrl') AS onPr,
         EXISTS (SELECT 1 FROM events e WHERE e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind = 'action.done'
          AND json_extract(e.payload, '$.unknown') IS NULL) AS done
       FROM actions x JOIN approvals a ON a.action_id = x.id
       WHERE x.tool = 'coding.push_pr' AND json_extract(x.args, '$.branch') = ?
       ORDER BY x.created DESC, x.rowid DESC LIMIT 1`,
    )
    .get(`coding/${job}`) as unknown as CardRow | undefined;
  if (!card) return { state: 'ending' };
  if (card.decision === null && card.expires > now.toISOString()) return { state: 'card', approval: card.id };
  if (card.decision === 'approve') {
    // F-191-T27: the job added its work to a PR that was open already, which holds the step on GitHub.
    if (card.done && card.onPr) return 'pr';
    // Approved for the run before: NERV makes no second card for the branch, so the owner opens the new work's PR.
    if (card.decided && card.decided < since) return { state: 'unopened' };
    return { state: card.done ? 'open' : opening ? 'opening' : 'failed' };
  }
  // A card that ended before the job's newest run says nothing about that run.
  if (card.created < since && (card.decided ?? card.expires) < since) return { state: 'ending' };
  return card.decision === null || card.decision === 'expired' ? 'expired' : 'rejected';
}

/**
 * The steps (repo:ID) that finished work holds. A card with no row gets one here: made before the table, from the job
 * view, or for a job that had not passed. A row whose card was rejected or expired ends here.
 */
export function heldSteps(db: DatabaseSync, now = new Date()): Map<string, StepHold> {
  const held = new Map<string, StepHold>();
  // A database that keeps no approvals has no finished jobs either.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'approvals'").get()) return held;
  const row = db.prepare('SELECT 1 FROM step_holds WHERE job_id = ? AND ended IS NULL');
  const cards = waitingJobCards(db, now);
  const pushing = (job: string) => [...cards.values()].some((c: WaitingJobCard) => c.job === job && c.opening);
  for (const [step, card] of cards) if (!row.get(card.job)) fillHold(db, { jobId: card.job, step }, card.created);
  const rows = db
    .prepare('SELECT job_id AS job, step, since, pr FROM step_holds WHERE ended IS NULL ORDER BY since')
    .all() as unknown as { job: string; step: string; since: string; pr: number | null }[];
  for (const { job, step, since, pr } of rows) {
    const state = cardState(db, { job, since }, pushing(job), now);
    if (typeof state === 'string') endHold(db, job, state, now);
    else {
      const hold: StepHold = { job, since, state: 'ending', ...state, ...(pr ? { pr } : {}) };
      if ((cardMissing(hold, now) || noPr(hold)) && !newestRun(db, job)) hold.away = true;
      held.set(step, hold);
    }
  }
  return held;
}

/** B-516-T08: at every service start, in the caller's write transaction: the rows as the cards are now, old ones gone. */
export function refreshHolds(db: DatabaseSync, now = new Date()): void {
  heldSteps(db, now);
  db.prepare('DELETE FROM step_holds WHERE ended < ?').run(new Date(now.getTime() - KEEP_ENDED_MS).toISOString());
}
