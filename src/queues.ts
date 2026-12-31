// F-164-T12: the one queue model (docs/decisions/workshop-v2.md, 5c). Plain TypeScript: which steps a queue's closed
// batch holds, and which of them it starts next. Where the state lives (F-185-T01), who runs a step (F-185-T03) and
// starting agents (F-185-T04) build on this module.
import { DEFAULT_JOBS_PER_REPO, type JobWait, type StillDraft } from './job-rules.ts';
import { queueName } from './queue-runs.ts';
import { agentCanStart, isOwnersStep, liveClaim, type WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';
import { batchTier, type StepTier } from './step-tier.ts';

/** A closed batch holds this many steps, frozen when it starts (owner 2026-12-05). */
export const BATCH_SIZE = 10;
/** F-240-T03: the built steps a queue closes, at most, after each batch of its own work. */
export const CLOSE_AFTER_BATCH = 3;

/**
 * Why a batch step does not start now: it waits on an open step in another queue, on a parked one, or (B-449-T01) on
 * one implemented but not verified and in no batch.
 */
export interface QueueWait {
  step: string;
  on: string;
  queue: number | 'parked' | 'verification';
}

/** F-185-T11: a queue takes no new step while the step's repository has more than this many open PRs (a setting). */
export const OPEN_PR_LIMIT = 10;

/** F-185-T41: a queue takes no new step in a repository with this many open drafts or more. */
export const DRAFT_PR_CAP = 10;
/** F-185-T48: the drafts of a repository in all, those that cannot move too: jobs that all end red do not go on for ever. */
export const DRAFTS_IN_ALL = 30;

/**
 * A repository's open PR count: `open` counts the ready PRs, `drafts` the drafts that still move (none when absent),
 * `still` names the other drafts; or why it cannot be read.
 */
export type OpenPrCount = { open: number; drafts?: number; still?: StillDraft[] } | { open: null; why: string };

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
  /** The drafts that cannot move: `drafts` leaves them out, or counts them too (`all`). */
  still?: StillDraft[];
  all?: true;
  /** F-185-T42: only this repository's steps wait: the queue goes on with those of others. */
  passed?: true;
}

/** F-256-T78: under half of each limit of drafts; a count that is not known is not few. */
export const fewDrafts = (count: OpenPrCount | undefined): boolean =>
  count !== undefined &&
  count.open !== null &&
  (count.drafts ?? 0) < DRAFT_PR_CAP / 2 &&
  (count.drafts ?? 0) + (count.still?.length ?? 0) < DRAFTS_IN_ALL / 2;

/** The wait the count asks for, or null when the queue may take the step. */
export function prWait(repo: string, count: OpenPrCount, limit = OPEN_PR_LIMIT): PrWait | null {
  if (count.open === null) return { repo, open: null, limit, why: count.why };
  if (count.open > limit) return { repo, open: count.open, limit };
  const drafts = count.drafts ?? 0;
  const all = drafts + (count.still?.length ?? 0);
  if (drafts < DRAFT_PR_CAP)
    return all < DRAFTS_IN_ALL
      ? null
      : { repo, open: count.open, limit, drafts: all, draftCap: DRAFTS_IN_ALL, still: count.still, all: true };
  const still = count.still ? { still: count.still } : {};
  return { repo, open: count.open, limit, drafts, draftCap: DRAFT_PR_CAP, ...still };
}

/**
 * B-516-T01: why the queue will not start an open batch step although it is its turn: it already has an open PR from an
 * earlier job (the queue waits on that PR or its fix), another agent holds its task claim, or its record is no longer
 * ready for the queue. The step stays open in the batch; the queue takes the next startable step, or waits with this
 * reason on the River when none can run.
 */
export interface QueueSkip {
  step: string;
  kind: 'pr' | 'claim' | 'not-ready' | 'card' | 'job';
  /** The open PR's number (kind 'pr'). */
  pr?: number;
  /** The claim's owner (kind 'claim'), when known. */
  by?: string;
  /** B-516-T03: the finished job's Open PR card (kind 'card'). */
  card?: { approval: string; job: string; opening?: boolean };
  /** F-239-T02: the jobs that run in its repository (kind 'job'). */
  wait?: JobWait;
}

export interface NextInQueue {
  /** The step the queue starts next, or null. */
  step: string | null;
  waiting: QueueWait[];
  /** Every step of the batch is done: the next batch can be frozen. */
  done: boolean;
  /** F-185-T11: each step it could take is in a repository with too many open PRs, or uncounted ones: the first of them. */
  prWait?: PrWait;
  /** F-185-T42: the first full repository it passed over to reach `step`. */
  passed?: PrWait;
  /** B-516-T01: the batch steps it did not start although it was their turn, each with why. */
  skipped: QueueSkip[];
}

/** B-294: a merged (Implemented) step, or one with 0 h left, waits for verification: it is never work to run. */
export function awaitsVerification(n: Pick<WorkGraphNode, 'state' | 'status' | 'remainingHours'>): boolean {
  return n.state !== 'done' && (toVerify(n) || n.remainingHours === 0);
}

/**
 * B-435: a prerequisite still in the graph and neither done nor merged keeps the step waiting, even when the index calls
 * it ready (a prerequisite in another repository); one no longer in the graph is closed. B-435-T04: the step's open
 * prerequisites, in its order.
 */
export function openPrerequisites(n: WorkGraphNode, byId: ReadonlyMap<string, WorkGraphNode>): string[] {
  return (n.dependsOn ?? []).filter((d) => {
    const p = byId.get(d);
    return !!p && p.state !== 'done' && p.status !== 'implemented';
  });
}

/** B-435: the first prerequisite the step still waits on (openPrerequisites), or undefined when none. */
export function waitsOnPrerequisite(n: WorkGraphNode, byId: ReadonlyMap<string, WorkGraphNode>): string | undefined {
  return openPrerequisites(n, byId)[0];
}

/** F-185-T18: the first open prerequisite of the step that is parked, or undefined: the views say "waits on X, parked". */
export function parkedPrerequisite(
  n: WorkGraphNode,
  byId: ReadonlyMap<string, WorkGraphNode>,
  parked: ReadonlySet<string>,
): string | undefined {
  return openPrerequisites(n, byId).find((d) => parked.has(d));
}

/**
 * B-445-T01: what a skipped step's skip depends on, as one string: its record's fields in the graph (an owner's answer
 * shows as its status, readiness or block changing), its linked PRs and the state of each prerequisite. Kept when the
 * skip is made; a different one later means something changed for the step (its task file, a PR merged, a prerequisite
 * landed), so the skip no longer holds. Never its claim: the skipping job's own claim ending is no change. Nor hours
 * counted anew (F-258-T10): the hours before stand in the mark, or every step set aside would start again.
 */
export function skipMark(n: WorkGraphNode, byId: ReadonlyMap<string, WorkGraphNode>): string {
  const was = (hours: number | null) => (n.hoursRecount ? n.hoursRecount.before : hours);
  return JSON.stringify([
    n.status,
    n.agentReady,
    n.block,
    was(n.remainingHours),
    n.title,
    n.category,
    n.ownerKind,
    was(n.agentHours),
    was(n.estimate),
    n.notBefore,
    (n.dependsOn ?? []).map((d) => [d, byId.get(d)?.state ?? null, byId.get(d)?.status ?? null]),
    (n.prs ?? []).map((p) => [p.number, p.state]),
  ]);
}

/** B-445-T02: work already on main: a merged PR or a main commit of `repo`, by its name ("PR #7") and its words. */
export interface ShippedWork {
  repo: string;
  ref: string;
  text: string;
  /** B-516-T06: an open PR whose file list GitHub cut: the last path in it. */
  readTo?: string;
}

const COMMIT_TYPES = new Set('build chore ci docs feat fix perf records refactor revert style test'.split(' '));

/**
 * B-445-T02: for each step of `steps` (repo:ID), the first of `sources` (newest first) of its repository whose text
 * names its ID, alone or inside a broader change ("B-441-T03, B-441-T04 and ..."). The ID is a whole token: B-001-T05
 * is not named by B-001-T050. B-516-T01: nor is it by another repository's step ("beta:B-001-T05"); a commit type
 * ("fix:B-001-T05") is no repository, and "harness:" is project-harness.
 */
export function shippedSteps(steps: readonly string[], sources: readonly ShippedWork[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const step of steps) {
    const [repo, id] = [step.slice(0, step.indexOf(':')), step.slice(step.indexOf(':') + 1)];
    const named = new RegExp(
      `(?<![A-Za-z0-9-])(?:([A-Za-z0-9-]+):)?${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`,
      'g',
    );
    const here = (prefix = repo) => {
      const p = prefix.toLowerCase();
      const own = repo.toLowerCase();
      return p === own || own.endsWith(`-${p}`) || COMMIT_TYPES.has(p);
    };
    // B-516-T03: a title may shorten the later IDs of one record ("B-516-T01, T02 and T03"): each names its step.
    const parts = /^(.+-T)(\d+)$/.exec(id);
    const shortened = parts
      ? new RegExp(
          `(?<![A-Za-z0-9-])(?:([A-Za-z0-9-]+):)?${parts[1]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\d+((?:\\s*(?:,\\s*(?:and|&)?|/|&|\\+|and)\\s*T\\d+)+)(?![A-Za-z0-9])`,
          'g',
        )
      : null;
    const namesShortened = (text: string) =>
      !!shortened &&
      [...text.matchAll(shortened)].some(
        (m) => here(m[1]) && [...m[2]!.matchAll(/T(\d+)/g)].some((t) => t[1] === parts![2]),
      );
    const source = sources.find(
      (s) => s.repo === repo && ([...s.text.matchAll(named)].some((m) => here(m[1])) || namesShortened(s.text)),
    );
    if (source) found.set(step, source.ref);
  }
  return found;
}

/**
 * B-445-T04: whether a skip's mark still holds for `n` when the graph at hand may lack its done prerequisites: on the
 * Workshop's open part, a done prerequisite is named only by its met edge (`metDone`, coordinator:B-030-T02) until the
 * done part arrives. Such a prerequisite reads as done with the status the mark saved for it when that was done too.
 */
export function skipMarkHolds(
  mark: string,
  n: WorkGraphNode,
  byId: ReadonlyMap<string, WorkGraphNode>,
  metDone: ReadonlySet<string>,
): boolean {
  const missing = (n.dependsOn ?? []).filter((d) => !byId.has(d) && metDone.has(d));
  if (!missing.length) return skipMark(n, byId) === mark;
  const saved = new Map(
    ((JSON.parse(mark) as unknown[])[10] as [string, string | null, string | null][]).map((d) => [d[0], d]),
  );
  const look = new Map(byId);
  for (const d of missing) {
    const s = saved.get(d);
    look.set(d, { state: 'done', status: s?.[1] === 'done' ? s[2] : 'done' } as WorkGraphNode);
  }
  return skipMark(n, look) === mark;
}

export const byOrder = (a: WorkGraphNode, b: WorkGraphNode) =>
  (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);

/**
 * The next closed batch: up to `size` steps an agent can start now, in the committed order, leaving out steps already
 * in another queue's batch (`taken`) and parked steps. F-185-T23 (owner 2026-12-12): the first such step sets the
 * batch's affinity, and only steps of a record or an area already in the batch join it, in order, so unrelated work
 * waits for the next batch; with `hours`, the batch stops before its agent hours pass that cap, the first step always taken; a step with an owner part (an answer, a check or a review)
 * goes alone. F-185-T22: a step waiting on a prerequisite in `unreleased` (merged, but in no published release of its
 * library) is not ready. F-185-T25: a batch takes steps of one model tier, `tier` being that of the steps it goes on
 * with, so a small step does not ride on a strong model; a step without a tier goes with any.
 */
export function freezeBatch(
  nodes: readonly WorkGraphNode[],
  {
    taken,
    parked = new Set(),
    size = BATCH_SIZE,
    hours = Infinity,
    unreleased = new Set(),
    tier = null,
    order,
  }: {
    taken: ReadonlySet<string>;
    parked?: ReadonlySet<string>;
    size?: number;
    hours?: number;
    unreleased?: ReadonlySet<string>;
    tier?: StepTier | null;
    /** F-256-T29: the planner's order (planOrder): inside an area its steps go in it; areas, pinned steps and repairs (before all, below 0) stay. */
    order?: ReadonlyMap<string, number>;
  },
): string[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const ready = nodes
    .filter(
      (n) =>
        n.kind === 'step' &&
        agentCanStart(n) &&
        !waitsOnPrerequisite(n, byId) &&
        !taken.has(n.id) &&
        !parked.has(n.id) &&
        !(unreleased.size && n.dependsOn.some((d) => unreleased.has(d))),
    )
    .sort(byOrder);
  if (order) {
    const none = Number.MAX_SAFE_INTEGER;
    const movable = (n: WorkGraphNode) => !n.pinned && (n.placement ?? 0) >= 0;
    for (const area of new Set(ready.filter(movable).map((n) => n.area))) {
      const slots = ready.flatMap((n, i) => (movable(n) && n.area === area ? [i] : []));
      const sorted = slots.map((i) => ready[i]!).sort((a, b) => (order.get(a.id) ?? none) - (order.get(b.id) ?? none));
      slots.forEach((slot, k) => (ready[slot] = sorted[k]!));
    }
  }
  const fits = (n: WorkGraphNode, of: StepTier | null) => !of || !n.tier || n.tier === of;
  const first = ready.find((n) => fits(n, tier));
  if (!first || size < 1) return [];
  if (first.ownerKind !== null) return [first.id];
  const batch = [first];
  const records = new Set<string | null>(first.parent === null ? [] : [first.parent]);
  const areas = new Set([first.area]);
  let used = stepAgentHours(first);
  let of = batchTier([tier, first.tier]);
  for (const n of ready.slice(ready.indexOf(first) + 1)) {
    if (!fits(n, of)) continue;
    if (batch.length >= size) break;
    if (n.ownerKind !== null || !(records.has(n.parent) || areas.has(n.area))) continue;
    const h = stepAgentHours(n);
    if (used + h > hours + 1e-9) continue;
    batch.push(n);
    if (n.parent !== null) records.add(n.parent);
    areas.add(n.area);
    used += h;
    of ??= n.tier ?? null;
  }
  return batch.map((n) => n.id);
}

/**
 * F-185-T26: the steps the owner named for a queue, in their order, resolved against the work graph: a bare ID names
 * the one step of that ID in any repository. One an agent cannot start now is skipped with its reason in words, never
 * run out of order; one already frozen in an earlier batch of this queue (`earlier`) is left out without a word,
 * unless this queue already did it (`doneHere`, each with its words): B-445-T09: that is refused with them.
 */
export function namedSteps(
  named: readonly string[],
  nodes: readonly WorkGraphNode[],
  {
    taken,
    earlier,
    doneHere = new Map(),
  }: {
    taken: ReadonlySet<string>;
    earlier: ReadonlySet<string>;
    doneHere?: ReadonlyMap<string, string>;
  },
): { steps: string[]; skipped: string[] } {
  const steps: string[] = [];
  const skipped: string[] = [];
  for (const name of named) {
    const found = nodes.filter((n) => n.kind === 'step' && (n.id === name || n.id.endsWith(`:${name}`)));
    const n = found.length === 1 ? found[0]! : null;
    if (n && ((earlier.has(n.id) && !doneHere.has(n.id)) || steps.includes(n.id))) continue;
    const why =
      found.length > 1
        ? 'more than one repository has it, name it repo:ID'
        : !n
          ? 'not a step in the work graph'
          : n.state === 'done'
            ? 'done'
            : awaitsVerification(n)
              ? 'implemented, awaiting verification'
              : doneHere.has(n.id)
                ? doneHere.get(n.id)!
                : taken.has(n.id)
                  ? 'taken by another queue or a night draft'
                  : !agentCanStart(n)
                    ? 'not ready (a dependency is open, it is parked or it needs the owner)'
                    : null;
    if (why) skipped.push(`${n?.id ?? name} skipped: ${why}`);
    else steps.push(n!.id);
  }
  return { steps, skipped };
}

/**
 * F-185-T23: the calibrated agent hours a frozen batch holds at most (the 5 or 6 steps that ran out of context held
 * about 8 to 15 calibrated hours): an assumption, set here once. F-185-T17: the default until a queue's batch reports
 * record their hours done.
 */
export const BATCH_HOURS = 6;

/**
 * F-185-T17: a queue's batch budget in agent hours, and its basis: the hours done of the batches it is the median of,
 * newest first (none: the default, BATCH_HOURS).
 */
export interface BatchBudget {
  hours: number;
  batches: number[];
}

/** F-185-T17: the budget measures this many of a queue's last batches that ran out of context or finished. */
export const BUDGET_BATCHES = 5;

/** F-185-T17: the median of the hours done (newest first; the last BUDGET_BATCHES count), or the default with none. */
export function batchBudget(hoursDone: readonly number[]): BatchBudget {
  const batches = hoursDone.slice(0, BUDGET_BATCHES);
  if (!batches.length) return { hours: BATCH_HOURS, batches: [] };
  const sorted = [...batches].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const hours = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { hours: Math.round(hours * 100) / 100, batches };
}

/** F-185-T23: a step's agent hours for the batch cap, as planned (F-258-T10); one hour when it has no estimate. */
export const stepAgentHours = (n: WorkGraphNode) => agentHoursOf(n) ?? 1;
const agentHoursOf = (n: WorkGraphNode) =>
  n.hoursRecount ? n.hoursRecount.before : (n.remainingHours ?? n.agentHours);

/**
 * The step queue `queue` starts next: the first of its batch that is not done, not waiting for verification (B-294),
 * not parked, has every prerequisite
 * done, and that no job running in its repository holds back (`held`, F-239-T02). A step whose prerequisite is open
 * in another queue's batch, or parked, or (B-449-T01) awaiting verification in no batch, is listed in `waiting` and the
 * queue moves on.
 */
export function nextInQueue(
  queue: number,
  nodes: readonly WorkGraphNode[],
  {
    batches,
    held = () => null,
    parked = new Set(),
    openPrs,
    prLimit = OPEN_PR_LIMIT,
    verify = new Set(),
    now = new Date(),
    cards = new Map(),
  }: {
    batches: ReadonlyMap<number, readonly string[]>;
    /** F-239-T02: why a step does not start beside the jobs that run in its repository (src/job-rules.ts). */
    held?: (n: WorkGraphNode) => JobWait | null;
    parked?: ReadonlySet<string>;
    /** F-185-T11: each repository's open PR count; a repository missing here has a count that cannot be read. */
    openPrs?: ReadonlyMap<string, OpenPrCount>;
    prLimit?: number;
    /** F-252-T01: the batch's verify-and-close steps: one awaiting verification starts, past prerequisites that await it too. */
    verify?: ReadonlySet<string>;
    /** B-516-T01: for the claim's lease (live-index liveClaim). */
    now?: Date;
    /** B-516-T03: the steps whose finished job waits on its Open PR card (step-taken waitingJobCards). */
    cards?: ReadonlyMap<string, { approval: string; job: string; opening?: boolean }>;
  },
): NextInQueue {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isDone = (id: string) => byId.get(id)?.state === 'done';
  const queueOf = (id: string) => [...batches].find(([, steps]) => steps.includes(id))?.[0];
  const batch = batches.get(queue) ?? [];
  const waiting: QueueWait[] = [];
  const skipped: QueueSkip[] = [];
  // F-185-T42: a full repository's step keeps its place, and the queue looks for one of another repository.
  let full: PrWait | null = null;
  const open = batch.filter((id) => !isDone(id) && !parked.has(id));
  for (const id of open) {
    const n = byId.get(id);
    if (!n) continue;
    const checks = verify.has(id) && awaitsVerification(n);
    if (awaitsVerification(n) && !checks) continue;
    const blocker = n.dependsOn.find((d) => !isDone(d) && !(checks && byId.has(d) && awaitsVerification(byId.get(d)!)));
    if (blocker) {
      const b = byId.get(blocker);
      const other = parked.has(blocker)
        ? 'parked'
        : (queueOf(blocker) ?? (b && awaitsVerification(b) ? 'verification' : undefined));
      if (other !== undefined && other !== queue) waiting.push({ step: id, on: blocker, queue: other });
      continue;
    }
    const wait = held(n);
    if (wait) {
      skipped.push({ step: id, kind: 'job', wait });
      continue;
    }
    const card = cards.get(id);
    if (card) {
      skipped.push({ step: id, kind: 'card', card });
      continue;
    }
    // B-516-T01: a step frozen into the batch may since have gained an open PR (an earlier job ended open and NERV
    // opened its PR), a task claim from another agent, or lost its readiness. Starting a job on it would repeat work
    // (Q3 ran bricks:B-078-T01 twice) or step on a claim (queue 2 ran project-harness:F-155-T02 under a Claude claim),
    // so the queue does not start it; it takes the next startable step, and waits with the reason when none can. A
    // verify-and-close start (checks) is exempt: it runs an implemented step on its merged PR by design.
    if (!checks) {
      if (!agentCanStart(n)) {
        skipped.push({ step: id, kind: 'not-ready' });
        continue;
      }
      const openPr = (n.prs ?? []).find((p) => p.state === 'open');
      if (openPr) {
        skipped.push({ step: id, kind: 'pr', pr: openPr.number });
        continue;
      }
      if (liveClaim(n.claim, now)) {
        skipped.push({ step: id, kind: 'claim', ...(n.claim?.owner ? { by: n.claim.owner } : {}) });
        continue;
      }
    }
    const prs = openPrs && prWait(n.repo, openPrs.get(n.repo) ?? { open: null, why: 'not counted' }, prLimit);
    if (prs) {
      full ??= prs;
      continue;
    }
    return { step: id, waiting, done: false, ...(full ? { passed: full } : {}), skipped };
  }
  return { step: null, waiting, done: open.length === 0, ...(full ? { prWait: full } : {}), skipped };
}

/** F-164-T63: why Generate queue N took a step, or skipped one in its way. */
export type GeneratedNote =
  | { step: string; kind: 'taken'; why: 'next' | 'otherRepo' | 'docsOnly' }
  | { step: string; kind: 'skipped'; why: 'sameRepo' | 'waits'; queue: number | 'parked'; on: string };

export interface GeneratedQueue {
  /** The new queue's number. */
  queue: number;
  steps: string[];
  hours: number;
  /** The other queues' mean agent hours ahead, the hours the new one fills to; null when there is no other queue. */
  target: number | null;
  notes: GeneratedNote[];
}

/** The words generatedQueueNote reads, from the language bundle. */
export interface GeneratedQueueWords {
  wgQueueGenerated: string;
  wgQueueGeneratedFirst: string;
  wgQueueGeneratedNone: string;
  wgQueueStepsOne: string;
  wgQueueSteps: string;
}

/** F-164-T63, B-394: the note after Generate queue N, one step in the singular. */
export function generatedQueueNote(g: GeneratedQueue, t: GeneratedQueueWords): string {
  if (!g.steps.length) return t.wgQueueGeneratedNone;
  const steps = g.steps.length === 1 ? t.wgQueueStepsOne : t.wgQueueSteps.replace('{n}', String(g.steps.length));
  return (g.target === null ? t.wgQueueGeneratedFirst : t.wgQueueGenerated)
    .replace('{n}', queueName(g.queue))
    .replace('{steps}', steps)
    .replace('{hours}', String(Math.round(g.hours * 10) / 10))
    .replace('{target}', String(Math.round((g.target ?? 0) * 10) / 10));
}

/**
 * F-164-T63: a new queue filled from the order as a draft: in the committed order, the next ready agent steps not
 * queued or parked, until it holds about the other queues' mean hours ahead (or `size` steps). The queue rules
 * (F-164-T12) hold: a step whose repository as many other queues hold an open step in as may run there at once
 * (`jobsPerRepo`, F-239) is skipped, unless both are docs-only;
 * a step whose open prerequisite is in another queue, or parked, is skipped, not waited on. A locked step joins when its
 * open prerequisites are earlier in the new queue. Owner steps and steps waiting for verification stay out.
 */
export function generateQueue(
  nodes: readonly WorkGraphNode[],
  {
    queues,
    parked = [],
    size = BATCH_SIZE,
    jobsPerRepo = DEFAULT_JOBS_PER_REPO,
  }: { queues: readonly (readonly string[])[]; parked?: readonly string[]; size?: number; jobsPerRepo?: number },
): GeneratedQueue {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isOpen = (id: string) => byId.has(id) && byId.get(id)!.state !== 'done';
  const hoursOf = (n: WorkGraphNode) => agentHoursOf(n) ?? 0;
  const queueOf = new Map<string, number>();
  queues.forEach((q, i) => q.forEach((id) => queueOf.set(id, i + 1)));
  const parkedSet = new Set(parked);
  const ahead = queues.map((q) => q.filter(isOpen).reduce((sum, id) => sum + hoursOf(byId.get(id)!), 0));
  const target = ahead.length ? ahead.reduce((a, b) => a + b, 0) / ahead.length : null;
  /** Each full repository's first open step in another queue, which a step of that repository would wait for. */
  const held = new Map<string, WorkGraphNode & { queue: number }>();
  const inRepo = new Map<string, Map<number, WorkGraphNode>>();
  for (const [id, queue] of queueOf) {
    const n = byId.get(id);
    if (!n || n.state === 'done') continue;
    const firsts = inRepo.get(n.repo) ?? new Map<number, WorkGraphNode>();
    if (!firsts.has(queue)) firsts.set(queue, n);
    inRepo.set(n.repo, firsts);
  }
  for (const [repo, firsts] of inRepo) {
    const [queue, n] = [...firsts][0]!;
    if (firsts.size >= jobsPerRepo) held.set(repo, { ...n, queue });
  }
  const steps: string[] = [];
  const notes: GeneratedNote[] = [];
  let hours = 0;
  const candidates = nodes
    .filter(
      (n) =>
        n.kind === 'step' &&
        (n.state === 'available' ? agentCanStart(n) : n.state === 'locked' && !isOwnersStep(n)) &&
        !awaitsVerification(n) &&
        !queueOf.has(n.id) &&
        !parkedSet.has(n.id),
    )
    .sort(byOrder);
  for (const n of candidates) {
    if (steps.length >= size || (target !== null && hours >= target)) break;
    const open = n.dependsOn.filter((d) => isOpen(d) && !steps.includes(d));
    const away = open.find((d) => queueOf.has(d) || parkedSet.has(d));
    if (away) {
      notes.push({ step: n.id, kind: 'skipped', why: 'waits', queue: queueOf.get(away) ?? 'parked', on: away });
      continue;
    }
    if (open.length) continue;
    const other = held.get(n.repo);
    const docs = n.category === 'docs' && other?.category === 'docs';
    if (other && !docs) {
      notes.push({ step: n.id, kind: 'skipped', why: 'sameRepo', queue: other.queue, on: other.id });
      continue;
    }
    steps.push(n.id);
    hours += hoursOf(n);
    notes.push({ step: n.id, kind: 'taken', why: docs ? 'docsOnly' : held.size ? 'otherRepo' : 'next' });
  }
  return { queue: queues.length + 1, steps, hours, target, notes };
}
