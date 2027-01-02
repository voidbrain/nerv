/**
 * F-192-T04: every review NERV runs of a pull request, one row per PR, commit and base branch: who built it, who reads
 * it, on which model, when it was asked, began and ended, and what it said. Only NERV's service writes here (the reader
 * itself has no network, no shell and no sight of this database), so a row is a review that NERV saw happen. A row that
 * has no verdict says how it stands, late and stuck included, and is never read as an approval. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ReviewClass } from './review-class.ts';
import { transaction } from './sqlite-transaction.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS pr_reviews(
  id INTEGER PRIMARY KEY, repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL, base TEXT NOT NULL,
  class TEXT NOT NULL CHECK(class IN ('quick','design','security')), builders TEXT NOT NULL,
  reader TEXT, model TEXT, why TEXT,
  state TEXT NOT NULL CHECK(state IN ('waiting','running','approved','changes','failed','gone')),
  tries INTEGER NOT NULL DEFAULT 0, asked TEXT NOT NULL, started TEXT, ended TEXT, note TEXT,
  tokens INTEGER NOT NULL DEFAULT 0, findings TEXT, posted TEXT, shown TEXT, told TEXT, partly INTEGER NOT NULL DEFAULT 0,
  large INTEGER NOT NULL DEFAULT 0,
  UNIQUE(repo, pr, head, base))`;
/** Every run of a reader with its tokens: its whole share while it runs, and what it used once that is known. */
const RUNS = `
CREATE TABLE IF NOT EXISTS pr_review_runs(
  id INTEGER PRIMARY KEY, reader TEXT NOT NULL, review INTEGER NOT NULL, began TEXT NOT NULL, ended TEXT, tokens INTEGER NOT NULL)`;
/**
 * The last look at the pull requests: when one was whole, when one was tried, and why that one was not whole; and when the
 * owner was last told that a day used more tokens than planned.
 */
const LOOKS = `
CREATE TABLE IF NOT EXISTS pr_review_looks(
  id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT, tried TEXT NOT NULL, why TEXT, since TEXT, budget TEXT)`;

export type ReviewState = 'waiting' | 'running' | 'approved' | 'changes' | 'failed' | 'gone';

export interface ReviewFinding {
  where: string;
  what: string;
  /** It must be mended before the PR lands. */
  blocking: boolean;
  /** A security finding: never written on GitHub. */
  security: boolean;
}

export interface ReviewRow {
  id: number;
  repo: string;
  pr: number;
  head: string;
  /** The branch it goes to. */
  base: string;
  class: Exclude<ReviewClass, 'none'>;
  /** The models that built it, as far as its commits and NERV's jobs say. */
  builders: string[];
  /** The one review run that gave the verdict, its model, and why that model. */
  reader: string | null;
  model: string | null;
  why: string | null;
  state: ReviewState;
  tries: number;
  asked: string;
  /** When the reading that runs, or the last one, began: a review in parts is given a new start with each part. */
  started: string | null;
  ended: string | null;
  /** Why it waits, or why it failed. */
  note: string | null;
  tokens: number;
  findings: ReviewFinding[];
  /** When its verdict was written on the PR; when the PR was made ready or a draft again for it. */
  posted: string | null;
  shown: string | null;
  /** What the owner was last told of it. */
  told: string | null;
  /** 1: a part of the change was not read, so its verdict stands for no later commit. */
  partly: number;
}

/** A reader gets this long; one that is not done by then is stopped. */
export const REVIEW_LIMIT_MS = 25 * 60_000;
/** A review that has not begun after this long is late. */
export const REVIEW_LATE_MS = 60 * 60_000;
/** Runs without a verdict before NERV stops trying one commit. */
export const REVIEW_TRIES = 3;
/**
 * The tokens planned for one day's reviews (docs/design/F-248.md, "Token budget per day"): passing them is told and stops
 * nothing (F-192-T19). And the most one run may use. Input
 * read from the cache counts whole, as NERV's usage record counts it.
 */
export const REVIEW_DAY_TOKENS = 25_000_000;
export const REVIEW_RUN_TOKENS = 5_000_000;
/** The most one review may use in all, over its parts and tries, until the owner asks for it again (owner 2026-12-31). */
export const REVIEW_TOTAL_TOKENS = 15_000_000;
/** A review that used more than this is named, with its change, on its page and in the owner's notice (F-192-T20). */
export const REVIEW_LARGE_TOKENS = 3_000_000;
/** A change of more files than this is read in parts, each with its own share. */
export const REVIEW_PART_FILES = 50;

export type ReviewStand = 'approved' | 'changes' | 'failed' | 'running' | 'stuck' | 'waiting' | 'late';

/** How a review stands at `now`: one that runs past its limit is stuck, one that does not begin is late. */
export function reviewStand(row: Pick<ReviewRow, 'state' | 'asked' | 'started'>, now: Date): ReviewStand {
  const since = (at: string | null) => now.getTime() - Date.parse(at ?? '');
  if (row.state === 'approved' || row.state === 'changes' || row.state === 'failed') return row.state;
  // Two minutes for the stop itself. A start that cannot be read is stuck too.
  if (row.state === 'running') return since(row.started) <= REVIEW_LIMIT_MS + 2 * 60_000 ? 'running' : 'stuck';
  return since(row.asked) <= REVIEW_LATE_MS ? 'waiting' : 'late';
}

export interface ReviewVerdict {
  verdict: 'APPROVE' | 'CHANGES';
  findings: ReviewFinding[];
  tokens: number;
  /** Why a part of the change was not read, when one was not. It may name a path: never on GitHub. */
  broken?: string;
}

/** A look at the pull requests; `at`: the last whole one. `why`: the last try was not whole, `since`: since when none is. */
export interface ReviewLook {
  at: string | null;
  tried: string;
  why: string | null;
  since: string | null;
}

/** How strict each class is. */
export const REVIEW_RANK = { quick: 0, design: 1, security: 2 } as const;

type Key = Pick<ReviewRow, 'repo' | 'pr' | 'head' | 'base'>;

export class PrReviews {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
    db.exec(RUNS);
    db.exec(LOOKS);
    const columns = db.prepare('PRAGMA table_info(pr_reviews)').all();
    if (!columns.some((c) => c.name === 'partly'))
      db.exec('ALTER TABLE pr_reviews ADD COLUMN partly INTEGER NOT NULL DEFAULT 0');
    if (!columns.some((c) => c.name === 'large'))
      db.exec('ALTER TABLE pr_reviews ADD COLUMN large INTEGER NOT NULL DEFAULT 0');
  }

  private read(where: string, ...values: (string | number)[]): ReviewRow[] {
    return this.db
      .prepare(`SELECT * FROM pr_reviews ${where}`)
      .all(...values)
      .map((r) => ({
        ...(r as unknown as ReviewRow),
        builders: JSON.parse(String(r.builders)) as string[],
        findings: JSON.parse(String(r.findings ?? '[]')) as ReviewFinding[],
      }));
  }

  /** Every review of a PR, the oldest first. */
  of(repo: string, pr: number): ReviewRow[] {
    return this.read('WHERE repo=? AND pr=? ORDER BY id', repo, pr);
  }

  /** The reviews with no verdict yet, and those whose verdict is not on GitHub or not shown there yet. */
  open(): ReviewRow[] {
    return this.read(
      "WHERE state IN ('waiting','running') OR (state IN ('approved','changes') AND (posted IS NULL OR shown IS NULL)) ORDER BY id",
    );
  }

  newest(limit = 50): ReviewRow[] {
    return this.read('ORDER BY COALESCE(ended, started, asked) DESC, id DESC LIMIT ?', limit);
  }

  /** The reviews of the last 24 hours that used more than `REVIEW_LARGE_TOKENS` each, the newest first. */
  large(now: Date): ReviewRow[] {
    const since = now.getTime() - 24 * 60 * 60_000;
    return this.newest(500).filter(
      (r) => r.tokens > REVIEW_LARGE_TOKENS && Date.parse(r.ended ?? r.started ?? r.asked) >= since,
    );
  }

  /**
   * Asks for the review of a commit. One that was asked stays as it is, unless the PR now needs a stricter one than it
   * got, or it was given up because the PR had moved on or was closed. What must be mended stays known.
   */
  ask(pr: Key & { class: ReviewRow['class']; builders: readonly string[] }, now: Date): ReviewRow {
    const { repo, head, base } = pr;
    const key = [repo, pr.pr, head, base] as const;
    const rank = REVIEW_RANK;
    return transaction(this.db, () => {
      this.db
        .prepare(
          "INSERT OR IGNORE INTO pr_reviews(repo,pr,head,base,class,builders,state,asked) VALUES(?,?,?,?,?,?,'waiting',?)",
        )
        .run(...key, pr.class, JSON.stringify(pr.builders), now.toISOString());
      const row = this.read('WHERE repo=? AND pr=? AND head=? AND base=?', ...key)[0]!;
      if (row.state !== 'gone' && rank[row.class] >= rank[pr.class]) return row;
      if (row.state === 'running') return row; // its class is raised once it ended
      this.db
        .prepare(
          "UPDATE pr_reviews SET class=?, builders=?, state='waiting', tries=0, asked=?, started=NULL, ended=NULL, reader=NULL, model=NULL, why=NULL, note=NULL, posted=NULL, shown=NULL, told=NULL WHERE id=?",
        )
        .run(pr.class, JSON.stringify(pr.builders), now.toISOString(), row.id);
      return this.read('WHERE id=?', row.id)[0]!;
    });
  }

  /** Why a review that waits does not begin yet. */
  waits(id: number, note: string | null): void {
    this.db.prepare("UPDATE pr_reviews SET note=? WHERE id=? AND state='waiting'").run(note, id);
  }

  /** The start of a run: only of a review that waits, and each is a try. It holds its whole share of the day's tokens. */
  begins(
    id: number,
    run: { reader: string; model: string; why: string },
    now: Date,
    share = REVIEW_RUN_TOKENS,
  ): boolean {
    return transaction(this.db, () => {
      const { changes } = this.db
        .prepare(
          "UPDATE pr_reviews SET state='running', tries=tries+1, reader=?, model=?, why=?, started=?, note=NULL WHERE id=? AND state='waiting'",
        )
        .run(run.reader, run.model, run.why, now.toISOString(), id);
      if (Number(changes) !== 1) return false;
      this.db
        .prepare('INSERT INTO pr_review_runs(reader,review,began,tokens) VALUES(?,?,?,?)')
        .run(run.reader, id, now.toISOString(), share);
      return true;
    });
  }

  /** The next part of a run begins: the review is at work, so its limit counts from here. */
  reads(id: number, reader: string, now: Date): void {
    this.db
      .prepare("UPDATE pr_reviews SET started=? WHERE id=? AND reader=? AND state='running'")
      .run(now.toISOString(), id, reader);
  }

  /** What a run found so far, kept at once: a stop, a switch-off or a later try of this commit never loses it. */
  finds(id: number, reader: string, found: readonly ReviewFinding[]): void {
    this.db
      .prepare("UPDATE pr_reviews SET findings=? WHERE id=? AND reader=? AND state='running'")
      .run(JSON.stringify(found), id, reader);
  }

  /** The end of a run, once; what it used, or its whole share when nobody knows (null). Its tokens go to its review. */
  private ends(id: number, reader: string, tokens: number | null, now: Date): void {
    const { changes } = this.db
      .prepare('UPDATE pr_review_runs SET ended=?, tokens=COALESCE(?, tokens) WHERE reader=? AND ended IS NULL')
      .run(now.toISOString(), tokens, reader);
    if (Number(changes) === 1)
      this.db
        .prepare(
          'UPDATE pr_reviews SET tokens=tokens+(SELECT tokens FROM pr_review_runs WHERE reader=? ORDER BY id DESC LIMIT 1) WHERE id=?',
        )
        .run(reader, id);
  }

  /** The verdict of the run that is running, and of no other. */
  says(id: number, reader: string, v: ReviewVerdict, now: Date): boolean {
    return transaction(this.db, () => {
      this.ends(id, reader, v.tokens || null, now);
      const { changes } = this.db
        .prepare(
          "UPDATE pr_reviews SET state=?, ended=?, findings=?, partly=?, note=? WHERE id=? AND reader=? AND state='running'",
        )
        .run(
          v.verdict === 'APPROVE' ? 'approved' : 'changes',
          now.toISOString(),
          JSON.stringify(v.findings),
          v.broken ? 1 : 0,
          v.broken?.slice(0, 300) ?? null,
          id,
          reader,
        );
      return Number(changes) === 1;
    });
  }

  /**
   * A run that ended with no verdict: it waits for another try, or has failed after `REVIEW_TRIES`, or at once when no
   * other try can mend it (`last`). `tokens` null: nobody knows what it used.
   */
  broke(
    id: number,
    reader: string,
    why: string,
    tokens: number | null,
    now: Date,
    last = false,
    found: readonly ReviewFinding[] = [],
  ): void {
    transaction(this.db, () => {
      this.ends(id, reader, tokens, now);
      // F-192-T20: what the parts that were read found is kept, never lost with the part that was not.
      if (found.length) this.finds(id, reader, found);
      this.db
        .prepare(
          "UPDATE pr_reviews SET state=CASE WHEN ? OR tries>=? THEN 'failed' ELSE 'waiting' END, ended=?, note=? WHERE id=? AND reader=? AND state='running'",
        )
        .run(last ? 1 : 0, REVIEW_TRIES, now.toISOString(), why.slice(0, 300), id, reader);
    });
  }

  /** NERV itself ended the run, so it says nothing of the change: the review waits again, with no try lost. */
  halted(id: number, reader: string, why: string, tokens: number | null, now: Date): void {
    transaction(this.db, () => {
      this.ends(id, reader, tokens, now);
      this.db
        .prepare(
          "UPDATE pr_reviews SET state='waiting', tries=tries-1, note=? WHERE id=? AND reader=? AND state='running'",
        )
        .run(why, id, reader);
    });
  }

  /** The runs that have no end, of any review: the ones NERV holds no reader of were cut by its stop. */
  runsOpen(): { review: number; reader: string }[] {
    return this.db.prepare('SELECT review, reader FROM pr_review_runs WHERE ended IS NULL').all() as {
      review: number;
      reader: string;
    }[];
  }

  /** A look begins; it is whole only once `looked` says so. */
  looks(now: Date): void {
    this.db
      .prepare(
        'INSERT INTO pr_review_looks(id,tried,since) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET tried=excluded.tried',
      )
      .run(now.toISOString(), now.toISOString());
  }

  /** The look ended: whole, or why it was not. */
  looked(why: string | null, now: Date): void {
    const at = now.toISOString();
    if (why === null) this.db.prepare('UPDATE pr_review_looks SET at=?, why=NULL, since=NULL WHERE id=1').run(at);
    else
      this.db
        .prepare('UPDATE pr_review_looks SET why=?, since=COALESCE(since, ?) WHERE id=1')
        .run(why.slice(0, 300), at);
  }

  lastLook(): ReviewLook | null {
    const row = this.db.prepare('SELECT at, tried, why, since FROM pr_review_looks WHERE id=1').get();
    return row ? { ...(row as unknown as ReviewLook) } : null;
  }

  /** When the owner was last told that a day used more tokens than planned (epoch ms); 0: never. */
  toldBudget(): number {
    const row = this.db.prepare('SELECT budget FROM pr_review_looks WHERE id=1').get() as
      { budget: string | null } | undefined;
    return Date.parse(row?.budget ?? '') || 0;
  }

  tellsBudget(now: Date): void {
    const at = now.toISOString();
    this.db
      .prepare('INSERT INTO pr_review_looks(id,tried,budget) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET budget=?')
      .run(at, at, at);
  }

  /** The PR was closed, or has a newer commit: no verdict of this commit is needed. A verdict stays. */
  gone(id: number): void {
    this.db.prepare("UPDATE pr_reviews SET state='gone' WHERE id=? AND state IN ('waiting','running')").run(id);
  }

  /** What a review that has its verdict still waits for; why one was not read whole stays. */
  notes(id: number, note: string | null): void {
    this.db
      .prepare(
        "UPDATE pr_reviews SET note=COALESCE(?, CASE WHEN partly THEN note END) WHERE id=? AND state IN ('approved','changes')",
      )
      .run(note, id);
  }

  mark(id: number, what: 'posted' | 'shown', now: Date): void {
    this.db.prepare(`UPDATE pr_reviews SET ${what}=? WHERE id=?`).run(now.toISOString(), id);
  }

  /** True once for each thing the owner is told of a review. */
  tells(id: number, what: string): boolean {
    return (
      Number(this.db.prepare('UPDATE pr_reviews SET told=? WHERE id=? AND told IS NOT ?').run(what, id, what).changes) >
      0
    );
  }

  /** A review of many tokens is told, once; true when it was not yet. */
  tellsLarge(id: number): boolean {
    return Number(this.db.prepare('UPDATE pr_reviews SET large=1 WHERE id=? AND large=0').run(id).changes) > 0;
  }

  /**
   * A review that failed is tried again. Never one that has a verdict: asking until a reader says yes would be a way
   * past the review.
   */
  again(repo: string, pr: number, now: Date): number {
    const { changes } = this.db
      .prepare(
        "UPDATE pr_reviews SET state='waiting', tries=0, asked=?, note=NULL, told=NULL WHERE repo=? AND pr=? AND state='failed'",
      )
      .run(now.toISOString(), repo, pr);
    return Number(changes);
  }

  /** The tokens of a review's ended runs since it was asked for, by the look or by the owner again. */
  usedSinceAsked(id: number): number {
    const row = this.db
      .prepare(
        'SELECT COALESCE(SUM(r.tokens), 0) AS used FROM pr_review_runs r JOIN pr_reviews p ON p.id=r.review WHERE p.id=? AND r.ended IS NOT NULL AND r.began>=p.asked',
      )
      .get(id) as { used: number };
    return row.used;
  }

  /**
   * The tokens of every run that ended since, whatever came of it, and of each that runs the tokens it used so far
   * (`soFar`, by reader); its whole share when nobody knows them.
   */
  tokensSince(at: Date, soFar: ReadonlyMap<string, number> = new Map()): number {
    const rows = this.db
      .prepare('SELECT reader, tokens, ended FROM pr_review_runs WHERE ended IS NULL OR ended>=?')
      .all(at.toISOString()) as { reader: string; tokens: number; ended: string | null }[];
    return rows.reduce((sum, r) => sum + (r.ended === null ? (soFar.get(r.reader) ?? r.tokens) : r.tokens), 0);
  }
}

/** B-472: whether NERV recorded an approval of a PR, read on another connection for the pages. */
export function readByNerv(db: DatabaseSync | null, repo: string, pr: number): boolean {
  if (!db) return false;
  try {
    return !!db.prepare("SELECT 1 FROM pr_reviews WHERE repo=? AND pr=? AND state='approved'").get(repo, pr);
  } catch {
    return false; // no PR thread was opened in this database yet: it has no such table
  }
}
