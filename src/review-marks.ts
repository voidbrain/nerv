/**
 * F-166-T10: the owner's mark on a review result with an optional note, in NERV's SQLite. F-166-T36 (owner 2026-12-11,
 * "Evaluated"): a new mark is Evaluated; a row from before, Accepted or Declined, reads as evaluated too and is kept.
 * Operational state: kept per repository, result document and run date, so a newer run of the review reads To check
 * again. The Summary tab counts the results without a mark for their run.
 */
import type { DatabaseSync } from 'node:sqlite';
import { latestFindings, type ProjectHealth, type ReviewRun } from './workshop-health.ts';

export interface ReviewMark {
  repo: string;
  file: string;
  last: string;
  /** 'evaluated'; 'accepted' and 'declined' only on rows from before F-166-T36. */
  mark: 'evaluated' | 'accepted' | 'declined';
  note: string;
  /** F-166-T12: how an accepted result's effect is measured at the next run; '' for none (rows from before F-166-T36). */
  measure?: Measure;
  /** The skill the next run should use, when the measure is a skill. */
  skill?: string;
}

export const MEASURES = ['findings', 'skill', 'tokens'] as const;
export type Measure = (typeof MEASURES)[number] | '';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const RESULT = /^docs\/[A-Za-z0-9._/-]{1,200}$/;
const NOTE_MAX = 500;
const KEYS = ['repo', 'file', 'last', 'mark', 'note'];
const SKILL = /^[a-z][a-z0-9-]{0,39}$/;

/** F-166-T36: an accepted finding's measure checked: findings, skill or tokens; only a skill measure names one skill. */
export function parseMeasure(measure: unknown = '', skill: unknown = ''): { measure: Measure; skill: string } {
  if (measure !== '' && !MEASURES.includes(measure as (typeof MEASURES)[number]))
    throw new Error('measure is findings, skill or tokens.');
  if (measure === 'skill' ? typeof skill !== 'string' || !SKILL.test(skill) : skill !== '')
    throw new Error('A skill measure names one skill, and only a skill measure does.');
  return { measure: measure as Measure, skill: skill as string };
}

/** The run day of a measure or a mark, YYYY-MM-DD. */
export const RUN_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A mark checked: a repository, its result document under docs/, the run's day, Evaluated and up to 500 characters. */
export function parseReviewMark(value: unknown): ReviewMark {
  const v = value as Record<string, unknown> | null;
  if (v && typeof v === 'object' && ('measure' in v || 'skill' in v))
    throw new Error('measure and skill go on an accepted finding, not on a result.');
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !KEYS.includes(k)))
    throw new Error('A mark takes repo, file, last, mark and note.');
  if (typeof v.repo !== 'string' || !REPO.test(v.repo)) throw new Error('repo must name a repository.');
  if (typeof v.file !== 'string' || !RESULT.test(v.file) || v.file.split('/').includes('..'))
    throw new Error('file must be a document under docs/.');
  if (typeof v.last !== 'string' || !RUN_DAY.test(v.last)) throw new Error('last must be the run day, YYYY-MM-DD.');
  if (v.mark === 'accepted' || v.mark === 'declined')
    throw new Error('mark is evaluated: Accept and Decline are per finding.');
  if (v.mark !== 'evaluated') throw new Error('mark is evaluated.');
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
    // F-166-T12: a table from before measures gains them, empty.
    const columns = (db.prepare('PRAGMA table_info(workshop_review_marks)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    for (const c of ['measure', 'skill'])
      if (!columns.includes(c)) db.exec(`ALTER TABLE workshop_review_marks ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`);
  }

  list(): ReviewMark[] {
    return this.db
      .prepare(
        'SELECT repo, file, last, mark, note, measure, skill FROM workshop_review_marks ORDER BY repo, file, last',
      )
      .all() as unknown as ReviewMark[];
  }

  /** F-166-T36: marking a result again keeps a measure saved before, so its effect still shows. */
  save(input: unknown, now = new Date()): ReviewMark {
    const m = parseReviewMark(input);
    this.db
      .prepare(
        'INSERT INTO workshop_review_marks(repo, file, last, mark, note, updated) VALUES(?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(repo, file, last) DO UPDATE SET mark = excluded.mark, note = excluded.note, ' +
          'updated = excluded.updated',
      )
      .run(m.repo, m.file, m.last, m.mark, m.note, now.toISOString());
    return m;
  }
}

/** The owner's mark on a review's latest result, or null when it has none (To check); any mark reads Evaluated. */
export function markOf(
  marks: readonly ReviewMark[],
  repo: string,
  review: { last: string | null; result?: string },
): ReviewMark | null {
  return marks.find((m) => m.repo === repo && m.file === review.result && m.last === review.last) ?? null;
}

/**
 * What is left to check: F-166-T18, each undecided finding of a review's latest run (`decided` holds the keys the owner
 * decided since the view was read); a review whose run lists no findings counts once while its result has no mark.
 */
export function resultsToCheck(
  projects: readonly ProjectHealth[],
  marks: readonly ReviewMark[],
  decided: ReadonlySet<string> = new Set(),
): number {
  return projects.reduce(
    (n, p) =>
      n +
      p.reviews.reduce((m, r) => {
        const findings = latestFindings(r);
        if (findings) return m + findings.filter((f) => !f.decision && !(f.key && decided.has(f.key))).length;
        return m + (r.result && r.last && !markOf(marks, p.repo, r) ? 1 : 0);
      }, 0),
    0,
  );
}

export type AdoptionEffect =
  | {
      state: 'worked' | 'no change' | 'worse';
      before: number;
      after: number;
      /** F-166-T27: tokens only, the same averages per activity counted on both sides. */
      byActivity?: { activity: ReviewJobTokens['activity']; before: number; after: number }[];
    }
  | { state: 'waiting' }
  | { state: 'not measured'; why: 'findings' | 'skills' | 'tokens' };

/** F-166-T27 (owner 2026-12-14): Tokens per session counts review and build (coding) jobs, shown split by activity. */
export const TOKEN_ACTIVITIES = ['review', 'coding'] as const;

/** F-166-T21: one review or build job's counted tokens (input plus output), from the private work-usage store. */
export interface ReviewJobTokens {
  repo: string;
  activity: (typeof TOKEN_ACTIVITIES)[number];
  started: string;
  tokens: number;
}

/**
 * F-166-T36: what adoptionEffect measures: an accepted finding's measure for its run (src/finding-decisions.ts), or a
 * result mark's from before F-166-T36.
 */
export interface MeasureOf {
  repo: string;
  last: string;
  mark?: ReviewMark['mark'];
  measure?: Measure;
  skill?: string;
}

/**
 * F-166-T12: what an accepted result changed, measured at the review's next run: findings still open (fewer worked),
 * or the named skill used (1) or not (0). F-166-T21: tokens compare the average per review job of that repository in
 * the accepted run (after the run before it, up to its day) with the next run's (after the accepted day, up to the
 * next run's day); not measured while either side has no counted job. F-166-T27: review and build jobs together decide
 * the state; byActivity splits the averages by activity. Null for a decline, a mark with no measure or
 * no runs.
 */
export function adoptionEffect(
  runs: readonly ReviewRun[] | undefined,
  m: MeasureOf,
  tokens: readonly ReviewJobTokens[] = [],
): AdoptionEffect | null {
  if (!runs || m.mark === 'declined' || !m.measure) return null;
  const at = runs.findIndex((r) => r.date === m.last);
  const [previous, run, next] = [runs[at - 1], runs[at], runs[at + 1]];
  if (!run) return null;
  if (!next) return { state: 'waiting' };
  let before: number, after: number;
  if (m.measure === 'tokens') {
    const average = (from: string, to: string, activity?: string): number | null => {
      const jobs = tokens.filter(
        (j) =>
          j.repo === m.repo &&
          (!activity || j.activity === activity) &&
          j.started.slice(0, 10) > from &&
          j.started.slice(0, 10) <= to,
      );
      return jobs.length ? Math.round(jobs.reduce((n, j) => n + j.tokens, 0) / jobs.length) : null;
    };
    const sides = (activity?: string) =>
      [average(previous?.date ?? '', run.date, activity), average(run.date, next.date, activity)] as const;
    const [b, a] = sides();
    if (b === null || a === null) return { state: 'not measured', why: 'tokens' };
    [before, after] = [b, a];
    const byActivity = TOKEN_ACTIVITIES.flatMap((activity) => {
      const [x, y] = sides(activity);
      return x === null || y === null ? [] : [{ activity, before: x, after: y }];
    });
    return { state: after < before ? 'worked' : after === before ? 'no change' : 'worse', before, after, byActivity };
  }
  if (m.measure === 'findings') {
    if (run.openFindings === null || next.openFindings === null) return { state: 'not measured', why: 'findings' };
    [before, after] = [run.openFindings, next.openFindings];
    return { state: after < before ? 'worked' : after === before ? 'no change' : 'worse', before, after };
  }
  if (next.skills === null) return { state: 'not measured', why: 'skills' };
  const skill = m.skill ?? '';
  [before, after] = [run.skills?.includes(skill) ? 1 : 0, next.skills.includes(skill) ? 1 : 0];
  return { state: after > before ? 'worked' : after === before ? 'no change' : 'worse', before, after };
}
