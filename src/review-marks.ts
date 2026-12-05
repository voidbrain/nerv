/**
 * F-166-T10: the owner's mark on a review result, Accepted or Declined with an optional note, in NERV's SQLite.
 * Operational state: kept per repository, result document and run date, so a newer run of the review reads To check
 * again. The Summary tab counts the results without a mark for their run.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ProjectHealth } from './workshop-health.ts';

export interface ReviewMark {
  repo: string;
  file: string;
  last: string;
  mark: 'accepted' | 'declined';
  note: string;
}

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const RESULT = /^docs\/[A-Za-z0-9._/-]{1,200}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NOTE_MAX = 500;
const KEYS = ['repo', 'file', 'last', 'mark', 'note'];

/** A mark checked: a repository, its result document under docs/, the run's day, the mark and up to 500 characters. */
export function parseReviewMark(value: unknown): ReviewMark {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.includes(k)))
    throw new Error('A mark takes repo, file, last, mark and note.');
  if (typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('repo must name a repository.');
  if (typeof v.file !== 'string' || !RESULT.test(v.file) || v.file.split('/').includes('..'))
    throw new Error('file must be a document under docs/.');
  if (typeof v.last !== 'string' || !DAY.test(v.last)) throw new Error('last must be the run day, YYYY-MM-DD.');
  if (v.mark !== 'accepted' && v.mark !== 'declined') throw new Error('mark is accepted or declined.');
  const note = v.note === undefined ? '' : typeof v.note === 'string' ? v.note.trim() : null;
  if (note === null || note.length > NOTE_MAX) throw new Error(`A note has at most ${NOTE_MAX} characters.`);
  return { repo: v.repo, file: v.file, last: v.last, mark: v.mark, note };
}

export class ReviewMarkStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS workshop_review_marks(repo TEXT NOT NULL, file TEXT NOT NULL, last TEXT NOT NULL, ' +
        'mark TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY(repo, file, last))',
    );
  }

  list(): ReviewMark[] {
    return this.db
      .prepare('SELECT repo, file, last, mark, note FROM workshop_review_marks ORDER BY repo, file, last')
      .all() as unknown as ReviewMark[];
  }

  save(input: unknown, now = new Date()): ReviewMark {
    const m = parseReviewMark(input);
    this.db
      .prepare(
        'INSERT INTO workshop_review_marks(repo, file, last, mark, note, updated) VALUES(?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(repo, file, last) DO UPDATE SET mark = excluded.mark, note = excluded.note, updated = excluded.updated',
      )
      .run(m.repo, m.file, m.last, m.mark, m.note, now.toISOString());
    return m;
  }
}

/** The owner's mark on a review's latest result, or null when it has none (To check). */
export function markOf(
  marks: readonly ReviewMark[],
  repo: string,
  review: { last: string | null; result?: string },
): ReviewMark | null {
  return marks.find((m) => m.repo === repo && m.file === review.result && m.last === review.last) ?? null;
}

/** How many reviews have a result whose run the owner has not marked yet. */
export function resultsToCheck(projects: readonly ProjectHealth[], marks: readonly ReviewMark[]): number {
  return projects.reduce(
    (n, p) => n + p.reviews.filter((r) => r.result && r.last && !markOf(marks, p.repo, r)).length,
    0,
  );
}
