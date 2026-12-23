import { agentCanStart, inProgress, STEP_CATEGORIES, type StepCategory, type WorkGraphNode } from './live-index.ts';
import { LANE_MAX_REFS } from './lanes.ts';
import { awaitsVerification, byOrder, waitsOnPrerequisite } from './queues.ts';

/** F-223-T08: which steps `nerv lane propose --next N --category C [--repo R]` takes. */
export interface LaneNext {
  count: number;
  category: StepCategory;
  repo?: string;
}

/** The body of a lane proposal asks for the next steps by this shape; anything else is refused. */
export function parseLaneNext(raw: unknown): LaneNext {
  const n = raw as Record<string, unknown> | null;
  if (!n || typeof n !== 'object' || Object.keys(n).some((k) => !['count', 'category', 'repo'].includes(k)))
    throw new Error('next takes count, category and optionally repo.');
  if (typeof n.count !== 'number' || !Number.isInteger(n.count) || n.count < 1 || n.count > LANE_MAX_REFS)
    throw new Error(`--next is a whole number of steps, 1 to ${LANE_MAX_REFS}.`);
  if (typeof n.category !== 'string' || !(STEP_CATEGORIES as readonly string[]).includes(n.category))
    throw new Error(`--category is one of ${STEP_CATEGORIES.join(', ')}.`);
  if (n.repo !== undefined && typeof n.repo !== 'string') throw new Error('--repo is a repository id.');
  return { count: n.count, category: n.category as StepCategory, ...(n.repo !== undefined ? { repo: n.repo } : {}) };
}

/**
 * The next `count` steps of a category an agent can start now, in the live work graph's order (the Workshop order:
 * placement, then ID), as `repo:STEP-ID` refs. A step that waits on an open prerequisite, awaits verification, is
 * claimed or has an open PR is left out, and so is one already `taken` (a running job, a queue's batch, another lane)
 * or outside `repos` (codingRepos: a lane refuses it). Fewer than `count` may come back; the lane freezes exactly these.
 */
export function nextLaneRefs(
  nodes: readonly WorkGraphNode[],
  { count, category, repo }: LaneNext,
  { taken, repos }: { taken: ReadonlySet<string>; repos: ReadonlySet<string> },
  now: Date = new Date(),
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return nodes
    .filter(
      (n) =>
        n.kind === 'step' &&
        n.category === category &&
        repos.has(n.repo) &&
        (repo === undefined || n.repo === repo) &&
        agentCanStart(n) &&
        !awaitsVerification(n) &&
        !waitsOnPrerequisite(n, byId) &&
        !inProgress(n, taken, now),
    )
    .sort(byOrder)
    .slice(0, count)
    .map((n) => `${n.repo}:${n.stepId}`);
}
