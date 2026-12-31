/**
 * F-185-T48: the open pull requests that cannot become ready by themselves, each with who has to act: a red check, a
 * conflict and changes that a review asks for wait for a repair, an answer and a security finding for the owner. The
 * limit of drafts leaves them out. Read from what the lander's last round and the reviews wrote, never from GitHub.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { githubLimit } from './github-limit.ts';
import type { StillDraft } from './job-rules.ts';
import type { KeptWord } from './landing-rounds.ts';
import { countOpenPrs, countOpenPrsLater, ghList, OpenPrCounts } from './open-prs.ts';
import { noteDrafts } from './note-drafts.ts';
import { nextRole } from './pr-roles.ts';
import type { OpenPrCount } from './queues.ts';

/** A round is due every five minutes: older words are not believed, and every draft counts. */
const FRESH_MS = 60 * 60_000;

const has = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;

export function stillDrafts(db: DatabaseSync, repo: string, now = new Date()): Map<number, StillDraft['who']> {
  const still = new Map<number, StillDraft['who']>();
  if (!has(db, 'landing_rounds')) return still;
  const row = db.prepare('SELECT * FROM landing_rounds WHERE repo=?').get(repo) as
    { said?: string | null; prs: string } | undefined;
  // What nobody dated is old: `said` is written with the words, so a round that hangs or is cut makes none new.
  if (!row?.said || !(now.getTime() - Date.parse(row.said) <= FRESH_MS)) return still;
  const secret = securityFindings(db, repo);
  for (const { pr, lands, why } of JSON.parse(row.prs) as KeptWord[]) {
    if (lands) continue;
    if (why.startsWith("waits for the owner's answer")) still.set(pr, 'owner');
    else if (nextRole(why) === 'project-keeper') still.set(pr, secret.has(pr) ? 'owner' : 'project-keeper');
  }
  return still;
}

/** The open PRs of a repository, the drafts that cannot move named and not counted. */
export const countMoving = (
  db: DatabaseSync,
  repo: string,
  timeoutMs?: number,
  run: (args: string[]) => string = (a) => ghList(a, timeoutMs),
): OpenPrCount => countOpenPrs(repo, run, stillDrafts(db, repo), noteDrafts(db, repo));

/** The same from a store of its own, closed after it. */
export function countMovingIn(store: { db: DatabaseSync; close(): void }, repo: string, timeoutMs: number) {
  try {
    return countMoving(store.db, repo, timeoutMs);
  } finally {
    store.close();
  }
}

/** The same for the pages, read in the background. */
export const movingCounts = (db: DatabaseSync): OpenPrCounts =>
  new OpenPrCounts(
    (repo) => countOpenPrsLater(repo, stillDrafts(db, repo), noteDrafts(db, repo)),
    undefined,
    undefined,
    () => githubLimit.spare(),
  );

/** Those whose newest review has a security finding: it is never written where a repair would read it. */
function securityFindings(db: DatabaseSync, repo: string): Set<number> {
  if (!has(db, 'pr_reviews')) return new Set();
  const rows = db
    .prepare(
      `SELECT pr FROM pr_reviews r WHERE repo=? AND state='changes'
        AND id=(SELECT max(id) FROM pr_reviews WHERE repo=r.repo AND pr=r.pr AND state<>'gone')
        AND EXISTS (SELECT 1 FROM json_each(r.findings) f WHERE json_extract(f.value,'$.security'))`,
    )
    .all(repo) as { pr: number }[];
  return new Set(rows.map((r) => r.pr));
}
