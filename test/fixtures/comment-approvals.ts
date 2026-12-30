/**
 * A stand-in for src/review-gate.ts where a test is about landing and not about the review: the newest verdict among the
 * PR's invented comments, which the real gate never takes for an approval (test/review-gate.test.ts).
 */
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
