/**
 * F-185-T54: the pull requests of verify jobs, which carry a few lines of notes and records. They are drafts like any
 * other, but they never hold a queue: the limit of drafts leaves them out. Read from the queue's own steps (a step whose
 * brief is the verify brief, with its PR), never from GitHub. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { VERIFY_BRIEF } from './queue-store.ts';

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

/** The PR numbers of the verify steps of voidbrain/`repo` that name a PR. */
export function noteDrafts(db: DatabaseSync, repo: string): Set<number> {
  if (!has(db, 'queue_steps') || !has(db, 'queue_step_briefs')) return new Set();
  const rows = db
    .prepare(
      `SELECT s.pr FROM queue_steps s JOIN queue_step_briefs b ON b.queue = s.queue AND b.batch = s.batch AND b.step = s.step
        WHERE s.pr IS NOT NULL AND substr(s.step, 1, ?) = ? AND b.brief LIKE ?`,
    )
    .all(repo.length + 1, `${repo}:`, `${VERIFY_BRIEF}%`) as { pr: number }[];
  return new Set(rows.map((r) => r.pr));
}
