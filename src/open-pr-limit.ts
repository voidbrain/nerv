// How many open pull requests a repository may have before a queue takes no new step in it. Plain TypeScript.
import type { StillDraft } from './job-rules.ts';

/** F-185-T11: a queue takes no new step while the step's repository has more than this many open PRs (a setting). */
export const OPEN_PR_LIMIT = 10;
/** F-185-T76: how many more than that may be open in all, those that no landing can take and the drafts too. */
export const OPEN_ABOVE_LIMIT = 30;

/** F-185-T41: a queue takes no new step in a repository with this many open drafts or more. */
export const DRAFT_PR_CAP = 10;
/** F-185-T54: the drafts that change only records (docs/work), the notes of verify jobs, have a limit of their own. */
export const NOTE_PR_CAP = 20;
/** F-185-T48: the drafts of a repository in all, the notes and those that cannot move too: jobs that all end red do not go on for ever. */
export const DRAFTS_IN_ALL = 30;

/**
 * A repository's open PR count: `open` counts the ready PRs that a landing can take, `stuck` names the other ready ones;
 * `drafts` counts the drafts that still move (none when absent), `still` names the other drafts; or why it cannot be read.
 */
export type OpenPrCount =
  | { open: number; drafts?: number; notes?: number; still?: StillDraft[]; stuck?: StillDraft[] }
  | { open: null; why: string };

/**
 * F-185-T11: the queue waits for merging to catch up (`open` ready PRs above `limit`), for a count it cannot read, or
 * (F-185-T41) for the draft cap (`drafts` at `draftCap` or more).
 */
export interface PrWait {
  repo: string;
  open: number | null;
  limit: number;
  why?: string;
  drafts?: number;
  draftCap?: number;
  /** Those that cannot move: the number leaves them out, or counts them too (`all`). */
  still?: StillDraft[];
  all?: true;
  /** F-185-T54: `drafts` counts the ones that change records only. */
  records?: true;
  /** F-185-T42: only this repository's steps wait: the queue goes on with those of others. */
  passed?: true;
}

/** F-256-T78: under half of each limit of drafts; a count that is not known is not few. */
export const fewDrafts = (count: OpenPrCount | undefined): boolean =>
  count !== undefined &&
  count.open !== null &&
  (count.drafts ?? 0) < DRAFT_PR_CAP / 2 &&
  (count.drafts ?? 0) + (count.notes ?? 0) + (count.still?.length ?? 0) < DRAFTS_IN_ALL / 2;

/** The wait the count asks for, or null when the queue may take the step. */
export function prWait(repo: string, count: OpenPrCount, limit = OPEN_PR_LIMIT): PrWait | null {
  if (count.open === null) return { repo, open: null, limit, why: count.why };
  const notes = count.notes ?? 0;
  const stuck = count.stuck ?? [];
  const inAll = count.open + stuck.length + (count.drafts ?? 0) + notes + (count.still?.length ?? 0);
  if (inAll > limit + OPEN_ABOVE_LIMIT)
    return {
      repo,
      open: inAll,
      limit: limit + OPEN_ABOVE_LIMIT,
      still: [...stuck, ...(count.still ?? [])],
      all: true,
    };
  if (count.open > limit) return { repo, open: count.open, limit, ...(stuck.length ? { still: stuck } : {}) };
  if (notes >= NOTE_PR_CAP)
    return { repo, open: count.open, limit, drafts: notes, draftCap: NOTE_PR_CAP, records: true };
  const drafts = count.drafts ?? 0;
  const all = drafts + notes + (count.still?.length ?? 0);
  if (drafts < DRAFT_PR_CAP)
    return all < DRAFTS_IN_ALL
      ? null
      : { repo, open: count.open, limit, drafts: all, draftCap: DRAFTS_IN_ALL, still: count.still, all: true };
  const still = count.still ? { still: count.still } : {};
  return { repo, open: count.open, limit, drafts, draftCap: DRAFT_PR_CAP, ...still };
}
