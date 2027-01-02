/**
 * F-256-T44: the last runs of a role, newest first: when, what it concluded in one plain sentence, what came of it, and
 * the proof. Read from the records each run left (coding runs, review verdicts, Eva receipts), never from a run's own word
 * that it ran. A run without a conclusion says so; one that failed or stopped is never shown as nothing found. No detail
 * text is copied: a failure's detail may hold a secret, and a security review's findings are read only in NERV.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { fromReceipt } from './coding-job-history.ts';

/** `none`: it ended without a conclusion. */
export type RunConclusion = 'concluded' | 'none' | 'failed' | 'stopped';
/** What came of a run: a repair on a pull request, a step, a question to the owner, or nothing. */
export type RunCame = 'repair' | 'step' | 'question' | 'nothing';

export interface RoleRun {
  at: string;
  result: RunConclusion;
  text: string;
  came: RunCame;
  /** A link, or the pull request as `repository#number`, where the report or the verdict stands. */
  proof?: string;
}

/** The records that a role's runs are read from. */
export type RunRecord = 'coding-runs' | 'pr-reviews' | 'eva-jobs';

const LAST = 5;
const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

interface CodingRow {
  step_id: string | null;
  ended: string;
  result: string;
  files_changed: number | null;
  pr: number | null;
  pr_url: string | null;
}
interface EndedVerdict {
  repo: string;
  pr: number;
  class: string;
  state: string;
  ended: string;
}
interface EvaRow {
  state: string;
  ended: string;
}

function codingRun(r: CodingRow): RoleRun {
  const step = r.step_id ? ` on ${r.step_id}` : '';
  const proof = r.pr_url ? { proof: r.pr_url } : {};
  if (r.result === 'failed')
    return { at: r.ended, result: 'failed', text: `It failed${step}; its log has why.`, came: 'nothing' };
  if (r.result === 'stopped')
    return { at: r.ended, result: 'stopped', text: `It was stopped${step}.`, came: 'nothing' };
  if (!r.files_changed)
    return {
      at: r.ended,
      result: 'none',
      text: `It ended${step} without a conclusion: nothing was changed.`,
      came: 'nothing',
    };
  const files = `${r.files_changed} file${r.files_changed === 1 ? '' : 's'}`;
  return {
    at: r.ended,
    result: 'concluded',
    text: `It changed ${files}${step}.`,
    came: r.pr ? 'step' : 'nothing',
    ...proof,
  };
}

function reviewRun(r: EndedVerdict): RoleRun {
  const proof = `${r.repo}#${r.pr}`;
  if (r.state === 'failed')
    return { at: r.ended, result: 'failed', text: `The review of ${proof} failed.`, came: 'nothing', proof };
  if (r.state === 'gone')
    return {
      at: r.ended,
      result: 'stopped',
      text: `The review of ${proof} ended: the pull request is gone.`,
      came: 'nothing',
      proof,
    };
  if (r.state === 'approved')
    return { at: r.ended, result: 'concluded', text: `It approved ${proof}.`, came: 'nothing', proof };
  // The repositories are public: the pull request only counts what a security review found (src/review-words.ts).
  const text =
    r.class === 'security'
      ? `It asked for changes on ${proof}; the owner reads them with: nerv review show ${proof}.`
      : `It asked for changes on ${proof}.`;
  return { at: r.ended, result: 'concluded', text, came: 'repair', proof };
}

function evaRun(r: EvaRow): RoleRun {
  const { result, interrupted } = fromReceipt(r.state);
  if (result === 'stopped')
    return {
      at: r.ended,
      result,
      text: interrupted ? 'The job was cut off before its end.' : 'The job was cancelled.',
      came: 'nothing',
    };
  if (result === 'finished')
    return { at: r.ended, result: 'concluded', text: 'The job ran to its end.', came: 'nothing' };
  return { at: r.ended, result: 'failed', text: 'The job failed; its receipt has why.', came: 'nothing' };
}

/** The last runs of one record, newest first; a run that has not ended and what was skipped are not runs. */
export function readRoleRuns(db: DatabaseSync, record: RunRecord, limit = LAST): RoleRun[] {
  const table = { 'coding-runs': 'coding_runs', 'pr-reviews': 'pr_reviews', 'eva-jobs': 'eva_jobs' }[record];
  if (!has(db, table)) return [];
  // A base of an older NERV may lack a column: it has no runs to show, and the times of the roles do not fail for it.
  try {
    return runsOf(db, record, limit);
  } catch {
    return [];
  }
}

function runsOf(db: DatabaseSync, record: RunRecord, limit: number): RoleRun[] {
  const rows = (sql: string) => db.prepare(sql).all(limit) as never[];
  switch (record) {
    case 'coding-runs':
      return rows(
        "SELECT step_id, ended, result, files_changed, pr, pr_url FROM coding_runs WHERE ended IS NOT NULL AND result <> 'running' ORDER BY ended DESC LIMIT ?",
      ).map(codingRun);
    case 'pr-reviews':
      return rows(
        "SELECT repo, pr, class, state, ended FROM pr_reviews WHERE ended IS NOT NULL AND state IN ('approved','changes','failed','gone') ORDER BY ended DESC LIMIT ?",
      ).map(reviewRun);
    case 'eva-jobs':
      return rows(
        "SELECT state, ended FROM eva_jobs WHERE ended IS NOT NULL AND state <> 'running' ORDER BY ended DESC LIMIT ?",
      ).map(evaRun);
  }
}
