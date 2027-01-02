/**
 * F-256-T73: the fixed limits, each with how its use is measured and what happens when it is reached. One without those
 * words, in both languages, is refused; one at 80 % is a finding of the project keeper, so none is hit without a word
 * before. Their words are English here, as every finding, and Italian in src/keeper-italian.ts. Plain TypeScript.
 */
import type { Reading } from './keeper.ts';
import { inItalian } from './notice-italian.ts';
import { OPEN_ABOVE_LIMIT } from './open-pr-limit.ts';
import { DRAFT_PR_CAP, DRAFTS_IN_ALL, OPEN_PR_LIMIT, type OpenPrCount } from './queues.ts';

type Counted = Exclude<OpenPrCount, { open: null }>;

export interface FixedLimit {
  id: string;
  name: string;
  max: number;
  whenReached: string;
  used(prs: Counted): number;
}

/** Those at which the queues take no new step in a project; `ready`: the owner's own number (`queueOpenPrLimit`). */
export const pullRequestLimits = (ready = OPEN_PR_LIMIT): FixedLimit[] => [
  {
    id: 'ready-prs',
    name: 'ready pull requests that a landing can take',
    max: ready,
    whenReached: 'the queues take no new step in this project once one more is open',
    used: (prs) => prs.open,
  },
  {
    id: 'moving-drafts',
    name: 'drafts that can still move',
    max: DRAFT_PR_CAP,
    whenReached: 'the queues take no new step in this project until there are fewer',
    used: (prs) => prs.drafts ?? 0,
  },
  {
    id: 'all-drafts',
    name: 'drafts in all',
    max: DRAFTS_IN_ALL,
    whenReached: 'the queues take no new step in this project until there are fewer',
    used: (prs) => (prs.drafts ?? 0) + (prs.still?.length ?? 0),
  },
  {
    id: 'all-open',
    name: 'open pull requests in all',
    max: ready + OPEN_ABOVE_LIMIT,
    whenReached: 'the queues take no new step in this project once one more is open',
    used: (prs) => prs.open + (prs.stuck?.length ?? 0) + (prs.drafts ?? 0) + (prs.still?.length ?? 0),
  },
];

/** The limits at 80 % or more; when nobody could count, it names those that were not measured. */
export function limitReading(limits: readonly FixedLimit[], prs: OpenPrCount): Reading {
  for (const { id, whenReached } of limits)
    if (!whenReached.trim() || inItalian(whenReached) === whenReached)
      throw new Error(`The limit ${id} does not say what happens when it is reached, in English and Italian.`);
  if (prs.open === null) return { unread: `Not measured: ${limits.map((l) => l.name).join(', ')}. ${prs.why}` };
  return {
    found: limits.flatMap(({ id, name, max, whenReached, used }) => {
      const now = used(prs);
      if (now * 5 < max * 4) return [];
      const what = `The limit of ${name} is at ${now} of ${max}. When it is reached, ${whenReached}.`;
      return [{ subject: id, what, clears: `Fewer than ${Math.ceil((max * 4) / 5)} are counted.` }];
    }),
  };
}
