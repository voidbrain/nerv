// F-164-T12: the one queue model (docs/decisions/workshop-v2.md, 5c). Plain TypeScript: which steps a queue's closed
// batch holds, and which of them it starts next. Where the state lives (F-185-T01), who runs a step (F-185-T03) and
// starting agents (F-185-T04) build on this module.
import { agentCanStart, type WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';

/** A closed batch holds this many steps, frozen when it starts (owner 2026-12-05). */
export const BATCH_SIZE = 10;

/** A job running in a repository; docs-only jobs may share a repository with each other. */
export interface RunningJob {
  queue: number;
  step: string;
  docsOnly: boolean;
}

/** Why a batch step does not start now: it waits on an open step in another queue, or on a parked one. */
export interface QueueWait {
  step: string;
  on: string;
  queue: number | 'parked';
}

/** F-185-T11: a queue takes no new step while the step's repository has more than this many open PRs (a setting). */
export const OPEN_PR_LIMIT = 10;

/** A repository's open PR count, or why it cannot be read. */
export type OpenPrCount = { open: number } | { open: null; why: string };

/** F-185-T11: the queue waits for merging to catch up (`open` above `limit`), or for a count it cannot read. */
export interface PrWait {
  repo: string;
  open: number | null;
  limit: number;
  why?: string;
}

/** The wait the count asks for, or null when the queue may take the step. */
export function prWait(repo: string, count: OpenPrCount, limit = OPEN_PR_LIMIT): PrWait | null {
  if (count.open === null) return { repo, open: null, limit, why: count.why };
  return count.open > limit ? { repo, open: count.open, limit } : null;
}

export interface NextInQueue {
  /** The step the queue starts next, or null. */
  step: string | null;
  waiting: QueueWait[];
  /** Every step of the batch is done: the next batch can be frozen. */
  done: boolean;
  /** F-185-T11: the step's repository has too many open PRs, or their count cannot be read: the queue takes nothing. */
  prWait?: PrWait;
}

/** B-294: a merged (Implemented) step, or one with 0 h left, waits for verification: it is never work to run. */
export function awaitsVerification(n: Pick<WorkGraphNode, 'state' | 'status' | 'remainingHours'>): boolean {
  return n.state !== 'done' && (toVerify(n) || n.remainingHours === 0);
}

const byOrder = (a: WorkGraphNode, b: WorkGraphNode) =>
  (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);

/**
 * The next closed batch: up to `size` steps an agent can start now, in the committed order, leaving out steps already
 * in another queue's batch (`taken`) and parked steps. F-185-T23 (owner 2026-12-12): the first such step sets the
 * batch's affinity, and only steps of a record or an area already in the batch join it, in order, so unrelated work
 * waits for the next batch; with `hours`, the batch stops before its agent hours times `ratio` (the calibrated
 * estimate) pass that cap, the first step always taken; a step with an owner part (an answer, a check or a review)
 * goes alone.
 */
export function freezeBatch(
  nodes: readonly WorkGraphNode[],
  {
    taken,
    parked = new Set(),
    size = BATCH_SIZE,
    hours = Infinity,
    ratio = 1,
  }: { taken: ReadonlySet<string>; parked?: ReadonlySet<string>; size?: number; hours?: number; ratio?: number },
): string[] {
  const ready = nodes
    .filter((n) => n.kind === 'step' && agentCanStart(n) && !taken.has(n.id) && !parked.has(n.id))
    .sort(byOrder);
  const first = ready[0];
  if (!first || size < 1) return [];
  if (first.ownerKind !== null) return [first.id];
  const batch = [first];
  const records = new Set<string | null>(first.parent === null ? [] : [first.parent]);
  const areas = new Set([first.area]);
  let used = stepAgentHours(first) * ratio;
  for (const n of ready.slice(1)) {
    if (batch.length >= size) break;
    if (n.ownerKind !== null || !(records.has(n.parent) || areas.has(n.area))) continue;
    const h = stepAgentHours(n) * ratio;
    if (used + h > hours + 1e-9) continue;
    batch.push(n);
    if (n.parent !== null) records.add(n.parent);
    areas.add(n.area);
    used += h;
  }
  return batch.map((n) => n.id);
}

/**
 * F-185-T23: the calibrated agent hours a frozen batch holds at most (the 5 or 6 steps that ran out of context held
 * about 8 to 15 calibrated hours): an assumption, set here once.
 */
export const BATCH_HOURS = 6;

/** F-185-T23: a step's agent hours left for the batch cap; one hour when it has no estimate. */
export const stepAgentHours = (n: WorkGraphNode) => n.remainingHours ?? n.agentHours ?? 1;

/**
 * The step queue `queue` starts next: the first of its batch that is not done, not waiting for verification (B-294),
 * not parked, has every prerequisite
 * done, and whose repository runs no other job (two docs-only steps may share one). A step whose prerequisite is open
 * in another queue's batch, or parked, is listed in `waiting` and the queue moves on.
 */
export function nextInQueue(
  queue: number,
  nodes: readonly WorkGraphNode[],
  {
    batches,
    running,
    parked = new Set(),
    openPrs,
    prLimit = OPEN_PR_LIMIT,
  }: {
    batches: ReadonlyMap<number, readonly string[]>;
    running: ReadonlyMap<string, RunningJob>;
    parked?: ReadonlySet<string>;
    /** F-185-T11: each repository's open PR count; a repository missing here has a count that cannot be read. */
    openPrs?: ReadonlyMap<string, OpenPrCount>;
    prLimit?: number;
  },
): NextInQueue {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isDone = (id: string) => byId.get(id)?.state === 'done';
  const queueOf = (id: string) => [...batches].find(([, steps]) => steps.includes(id))?.[0];
  const batch = batches.get(queue) ?? [];
  const waiting: QueueWait[] = [];
  const open = batch.filter((id) => !isDone(id) && !parked.has(id));
  for (const id of open) {
    const n = byId.get(id);
    if (!n || awaitsVerification(n)) continue;
    const blocker = n.dependsOn.find((d) => !isDone(d));
    if (blocker) {
      const other = parked.has(blocker) ? 'parked' : queueOf(blocker);
      if (other !== undefined && other !== queue) waiting.push({ step: id, on: blocker, queue: other });
      continue;
    }
    const busy = running.get(n.repo);
    if (busy && busy.step !== id && !(busy.docsOnly && n.category === 'docs')) continue;
    const wait = openPrs && prWait(n.repo, openPrs.get(n.repo) ?? { open: null, why: 'not counted' }, prLimit);
    if (wait) return { step: null, waiting, done: false, prWait: wait };
    return { step: id, waiting, done: false };
  }
  return { step: null, waiting, done: open.length === 0 };
}
