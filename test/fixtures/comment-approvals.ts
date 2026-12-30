/**
 * A stand-in for src/review-gate.ts where a test is about landing and not about the review: the newest verdict among the
 * PR's invented comments, which the real gate never takes for an approval (test/review-gate.test.ts).
 */
import { DatabaseSync } from 'node:sqlite';
import { PrReviews } from '../../src/pr-reviews.ts';
import { latestVerdict } from '../../src/queue-land.ts';
import type { MayLand } from '../../src/review-gate.ts';

export function approvedIn(list: readonly { number: number; comments?: unknown }[]): Map<number, MayLand> {
  return new Map(
    list.flatMap((pr) => {
      const said = latestVerdict(pr.comments, null);
      return said ? [[pr.number, { verdict: said.verdict, head: said.head }] as const] : [];
    }),
  );
}
export const mayLandIn = (list: readonly { number: number; comments?: unknown }[]) => async (_repo: string, pr: number) =>
  approvedIn(list).get(pr) ?? ({ verdict: 'NONE', head: null, why: 'no review' } as const);

/** NERV's own approval of a PR of `alpha`, in a test's database before anything opens it. */
export function approvedByNerv(path: string, pr: number, head: string): void {
  const db = new DatabaseSync(path);
  const reviews = new PrReviews(db);
  const now = new Date();
  const { id } = reviews.ask({ repo: 'alpha', pr, head, base: 'main', class: 'design', builders: [] }, now);
  reviews.begins(id, { reader: 'r', model: 'claude-opus-5-5', why: 'invented' }, now);
  reviews.says(id, 'r', { verdict: 'APPROVE', findings: [], tokens: 1 }, now);
  db.close();
}
