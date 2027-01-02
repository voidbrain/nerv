/**
 * F-181-T03: the batch river's plan (docs/design/batch-river.md, layout A). Each queue's closed batch now, frozen from
 * the Workshop order as src/queues.ts freezes it (F-164-T12), runs; the batches its refill would make after it come
 * next, each taking the steps the earlier batches finish. Plain TypeScript, no I/O.
 */
import { agentCanStart, isOwnersStep, type StepCategory, type WorkGraphNode } from './live-index.ts';
import {
  awaitsVerification,
  BATCH_SIZE,
  freezeBatch,
  namedSteps,
  nextInQueue,
  skipMarkHolds,
  waitsOnPrerequisite,
} from './queues.ts';
import { isoDay, landsAt, type ForecastItem } from './forecast.ts';
import { leftOut } from './queue-projects.ts';
import { freeSkip, realSkip, type QueueControlState } from './queue-runs.ts';
import { forSession } from './step-category.ts';
import type { PrLanding } from './step-landing.ts';
import { batchTier, type StepTier } from './step-tier.ts';
import type { StepBlock } from './workshop-runway.ts';

export { APPROVAL_NEXT, JOBS_USED, NEEDS_SAVE, STOPS_AFTER } from './river-words.ts';
export { noEndSteps } from './river-no-end.ts';

export interface RiverPlanStep {
  id: string;
  title: string;
  area: string;
  hours: number | null;
  /** The step its queue starts next. */
  next: boolean;
  /** B-294: merged or 0 h left: it waits for verification, not for an agent. */
  verify: boolean;
  /** F-181-T07: closed or implemented (or done in NERV's queue state): it counts as done in its batch. */
  done: boolean;
  /** B-435-T02: skipped in its store batch: drawn skipped, never its next step. */
  skipped: boolean;
  /** B-435-T02: why its store batch skipped it, else null. */
  reason: string | null;
  /** F-181-T07: it cannot start yet, its prerequisites not done: a hatched gene. */
  waiting: boolean;
  /** F-181-T16: the owner's step (🧑 on its icon). */
  owner: boolean;
  /** F-178-T10: the owner step's kind (procedure, decision), for its face and words; null for any other step. */
  ownerKind: string | null;
  /** F-181-T16: an agent step with an open owner step among its prerequisites: it waits on the owner. */
  waitsOnOwner: boolean;
  /** F-181-T40: its kind of work (code, docs, owner check…), said on its card; null when the index gives none. */
  category: StepCategory | null;
  /** F-185-T25: its model tier; null when it has none. */
  tier?: StepTier | null;
  /** F-185-T61: on a drafted step, the other queue that has it in a later batch of the plan. */ orQueue?: number;
  /** F-185-T69: only a session does it; no queue starts it. */ session?: boolean;
}

export interface RiverPlanBatch {
  /** "q1-b2": queue 1, its second batch from now. */
  id: string;
  queue: number;
  round: number;
  /** B-435-T02: the queue's own batch number, as `nerv queue N` says it: its store batch, then the ones after it. */
  number: number;
  zone: 'running' | 'queued' | 'future';
  /** B-368: a store batch whose steps are all done or skipped is done, even before its sweep. */
  status: 'running' | 'waiting' | 'done';
  steps: RiverPlanStep[];
  /** F-185-T25: the highest tier of its steps, the skipped ones left out: what its queue's model follows. */
  tier?: StepTier | null;
  /** F-181-T07: how many of its steps are done. */
  done: number;
  /** B-294: the open steps' remaining estimates only. */
  hoursLeft: number;
  /** The earliest forecast start of its steps (ms), or null when the forecast has none. */
  start: number | null;
  /** B-330: a store batch runs since its frozen time (ms); null for a planned batch. */
  since: number | null;
  /** The batches that hold a prerequisite of one of its steps. */
  dependsOn: string[];
  /** F-238-T11: its open steps with an open prerequisite in another batch, in its order. */
  needs: { step: string; needs: string; batch: string }[];
  /** B-602: the jobs left before its queue's limit stops it, when the batch holds more steps than that; else null. */
  stopsAfter?: number | null;
  /**
   * F-185-T61: the steps its queue holds past its number of jobs, up to a batch, in its order: drawn as a draft that
   * starts after Save. They carry no time, and are in no count of `steps`, `done` or `hoursLeft`.
   */
  draft?: RiverPlanStep[];
}

const byOrder = (a: WorkGraphNode, b: WorkGraphNode) =>
  (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);

const hoursOf = (n: WorkGraphNode) => n.remainingHours ?? n.agentHours;

/** F-181-T07: a step of a queue's batch as NERV's queue state keeps it (src/queue-store.ts). */
export interface KeptStep {
  step: string;
  state: string;
  /** B-435-T02: a skipped step's reason. */
  note?: string | null;
  /** The freeze's brief for the step ("verify and close…"). */
  brief?: string;
}

/** B-435-T02: a step's tick on its band: skipped (its store batch skipped it), done, running (its job runs) or to do. */
export function tickState(
  s: Pick<RiverPlanStep, 'id' | 'done' | 'skipped'>,
  active: string | undefined,
): 'done' | 'skipped' | 'running' | 'todo' {
  return s.skipped ? 'skipped' : s.done ? 'done' : s.id === active ? 'running' : 'todo';
}

/**
 * B-435-T02: the status a batch shows: a store batch runs only while a job (or an agent's claim) runs one of its steps;
 * else it waits.
 */
export function laneStatus(status: RiverPlanBatch['status'], active: boolean): RiverPlanBatch['status'] {
  return status === 'running' && !active ? 'waiting' : status;
}

/**
 * Review of #1878: a store batch runs while a step of it is run (`active`: a job or a claim), while the agent that said
 * it runs the batch (`nerv queue N start`) has not ended, between its steps too, or while a NERV job runs one of its
 * steps.
 */
export function laneRuns(
  steps: readonly string[],
  {
    active,
    agent,
    jobs,
  }: {
    active: string | undefined;
    agent: { ended: string | null } | null | undefined;
    jobs: readonly { repoId: string; stepId: string | null; state: string }[];
  },
): boolean {
  return (
    active !== undefined ||
    (!!agent && agent.ended === null) ||
    jobs.some((j) => j.state === 'running' && j.stepId !== null && steps.includes(`${j.repoId}:${j.stepId}`))
  );
}

/**
 * Review of #1878: why a store batch with open work waits: its queue is paused, else no job runs; null while it runs,
 * once it is done, for a planned batch, and during a PR wait (its own words say it).
 */
export function waitReason(
  b: Pick<RiverPlanBatch, 'zone' | 'status'>,
  runs: boolean,
  { paused, prWait }: { paused: boolean; prWait: boolean },
): 'paused' | 'no-job' | null {
  if (b.zone !== 'running' || b.status === 'done' || runs) return null;
  return paused ? 'paused' : prWait ? null : 'no-job';
}

/** B-435-T02: a closed store batch as the river plans from it: its steps, and the steps skipped in the batch before. */
export interface ClosedLane {
  steps: readonly KeptStep[];
  before: readonly string[];
}

/** B-435-T02: a queue's latest batch as GET /api/live-index/queue-batches serves it, as far as the lanes need it. */
export interface ServedLane {
  queue: number;
  batch: number;
  frozen: string;
  steps: readonly (KeptStep & { pr: number | null })[];
  closing?: { sweep: string; updated: string | null } | null;
  /** The steps skipped in the batch before and taken again in this one. */
  carried?: readonly { step: string; from: number; reason?: string | null; aside?: boolean }[];
}

/**
 * B-602: the queues whose batch, still open in the store, has nothing left to do: each step the store has open is done
 * or implemented in the graph, or gone from it, and nobody runs the batch (`runs`). A verify queue's implemented steps
 * are its work, and a batch whose steps are all done or skipped in the store is closed by its own sweep.
 */
export function overQueues<T extends ServedLane>(
  served: readonly T[],
  byId: ReadonlyMap<string, WorkGraphNode>,
  runs: (b: T) => boolean,
): Set<number> {
  const nothingLeft = (s: T['steps'][number]) => {
    const n = byId.get(s.step);
    return !n || n.state === 'done' || (awaitsVerification(n) && !s.brief?.startsWith('verify and close'));
  };
  // With no graph read yet, nothing is known to be over.
  if (!byId.size) return new Set();
  return new Set(
    served
      .filter((b) => {
        const open = b.steps.filter((s) => s.state === 'open');
        return open.length > 0 && open.every(nothingLeft) && !runs(b);
      })
      .map((b) => b.queue),
  );
}

/** B-602: overQueues with what is known of each step (`working`, src/working-marker.ts) and of NERV's jobs. */
export function idleOverQueues<T extends ServedLane & { agent?: { ended: string | null } | null }>(
  served: readonly T[],
  nodes: readonly WorkGraphNode[],
  working: ReadonlyMap<string, { source: string }>,
  jobs: readonly { repoId: string; stepId: string | null; state: string }[],
): Set<number> {
  const active = (id: string) => (working.get(id)?.source ?? 'pr') !== 'pr';
  return overQueues(served, new Map(nodes.map((n) => [n.id, n])), (b) => {
    const steps = b.steps.map((s) => s.step);
    return laneRuns(steps, { active: steps.find(active), agent: b.agent, jobs });
  });
}

/**
 * B-602: what a queue still needs from the owner before it starts a job: a waiting start card ('waits'), a start card
 * NERV has yet to make ('next', opencode-local only), or the owner's Save in the River ('save'); null once covered,
 * once its card was refused (the queue's health says why), or once its run's end passed.
 */
export function ownerApproval(
  batch: { state: string; cover?: string | null } | null,
  { runner, standingLive, ended = false }: { runner: string; standingLive: boolean; ended?: boolean },
): 'waits' | 'next' | 'save' | null {
  if (batch?.state === 'proposed') return 'waits';
  if (batch?.state === 'refused') return null;
  if (batch?.state === 'approved' && (!batch.cover || standingLive)) return null;
  if (ended) return null;
  if (runner === 'opencode-local') return 'next';
  return standingLive ? null : 'save';
}

/**
 * B-602: the jobs each limited queue up to `lanes` may still start: NERV's count (`limit`), else the run's setting
 * (`fromRuns`). A batch that runs `whole` (its own card, or an outside agent) keeps all its open steps while it is on
 * its lane (`open`), never once it moved to the past (`over` or closed).
 */
export function servedLimits(
  fromRuns: ReadonlyMap<number, number>,
  served: readonly {
    queue: number;
    steps: readonly { state: string }[];
    limit?: { left: number } | null;
    whole?: boolean;
  }[],
  open: ReadonlySet<number>,
  lanes: number,
): Map<number, number> {
  const limits = new Map(fromRuns);
  for (const b of served) {
    if (b.queue > lanes) continue;
    if (b.limit) {
      const left = b.whole && open.has(b.queue) ? b.steps.filter((s) => s.state === 'open').length : b.limit.left;
      limits.set(b.queue, left);
    } else if (b.limit === null) limits.delete(b.queue);
  }
  return limits;
}

/**
 * B-435-T02: the served batches split for the lanes: each queue's batch number; the open ones, which run on their
 * lanes; the ones their sweep closed, drawn in the past and planned from (`closed`). A closed batch's batch before is
 * read from what is served: the steps it skipped and this one took again (`carried`), and its other skips while it is
 * in the last day's past; an older batch's other skips are not served, so the river cannot hold them as the freeze does.
 * B-602: a batch that is `over` (overQueues) is closed too, as of its freeze, its open steps done.
 */
export function servedLanes<T extends ServedLane>(
  served: readonly T[],
  past: readonly PastBatchInput[],
  over: ReadonlySet<number> = new Set(),
): { open: T[]; numbers: Map<number, number>; past: PastBatchInput[]; closed: Map<number, ClosedLane> } {
  const swept = (b: T) => !!b.closing && b.closing.sweep !== 'open';
  const isClosed = (b: T) => swept(b) || over.has(b.queue);
  const shut = served
    .filter(isClosed)
    .map((b) =>
      swept(b) ? b : { ...b, steps: b.steps.map((s) => (s.state === 'open' ? { ...s, state: 'done' } : s)) },
    );
  return {
    open: served.filter((b) => !isClosed(b)),
    numbers: new Map(served.map((b) => [b.queue, b.batch])),
    past: shut.map((b) => ({ queue: b.queue, batch: b.batch, ended: b.closing?.updated ?? b.frozen, steps: b.steps })),
    closed: new Map(
      shut.map((b) => [
        b.queue,
        {
          steps: b.steps,
          before: [
            ...new Set([
              ...(b.carried ?? [])
                .filter((c) => c.from === b.batch - 1 && realSkip({ state: 'skipped', note: c.reason, aside: c.aside }))
                .map((c) => c.step),
              ...(past.find((p) => p.queue === b.queue && p.batch === b.batch - 1)?.steps ?? [])
                .filter(realSkip)
                .map((s) => s.step),
            ]),
          ],
        },
      ]),
    ),
  };
}

/**
 * B-445-T04: the skips that still hold, as QueueStore.heldSkips reads them: `marks` are each step's latest skip with the
 * mark it was made under (GET /api/live-index/queue-batches, `skipMarks`); one holds while the step's skipMark now is
 * that mark. A step the graph no longer has holds nothing. `metDone`: the done prerequisites the graph names only by a
 * met edge (metPrerequisites), so a skip holds on the open part alone as on the whole graph (skipMarkHolds).
 */
export function heldSkipSteps(
  marks: readonly { step: string; mark: string }[],
  byId: ReadonlyMap<string, WorkGraphNode>,
  metDone: ReadonlySet<string> = new Set(),
): Set<string> {
  return new Set(
    marks
      .filter((m) => {
        const n = byId.get(m.step);
        return !!n && skipMarkHolds(m.mark, n, byId, metDone);
      })
      .map((m) => m.step),
  );
}

/** B-612: how many steps a store batch still holds: open there, and not done in the graph. */
export function heldSteps(steps: readonly KeptStep[], byId: ReadonlyMap<string, WorkGraphNode>): number {
  return steps.filter((s) => s.state === 'open' && (byId.get(s.step)?.state ?? 'done') !== 'done').length;
}

/** B-612: the words the River and the Timeline use for why a queue above the saved number is still shown. */
export function overNumberText(
  {
    control,
    runs,
    steps,
    prs = 0,
    badged = false,
  }: {
    control?: 'paused' | 'stopped';
    runs: boolean;
    steps: number;
    prs?: number;
    /** F-181-T62: a badge beside these words says the control already. */
    badged?: boolean;
  },
  t: Record<
    | 'rvOver'
    | 'rvOverJob'
    | 'rvOverStep'
    | 'rvOverSteps'
    | 'rvOverPr'
    | 'rvOverPrs'
    | 'rvHealthPaused'
    | 'rvHealthStopped',
    string
  >,
): string {
  // A Stop ends the job, so a stopped queue finishes none.
  const why =
    control !== 'stopped' && runs
      ? t.rvOverJob
      : steps
        ? (steps === 1 ? t.rvOverStep : t.rvOverSteps).replace('{n}', String(steps))
        : (prs === 1 ? t.rvOverPr : t.rvOverPrs).replace('{n}', String(prs));
  const words = [...(control && !badged ? [control === 'paused' ? t.rvHealthPaused : t.rvHealthStopped] : []), why];
  return t.rvOver.replace('{why}', words.join(', '));
}

/**
 * B-612-T03: why a queue above the saved number `count` is still listed, from its latest batch its sweep has not closed
 * (the open steps it holds, a job or a claim `active` on one) and the `prs` of its done steps still landing
 * (landingPrs); null within the number, or when it holds nothing and lands nothing.
 */
export function queueOverNumber(
  queue: number,
  count: number,
  {
    batches,
    byId,
    controls,
    active,
    jobs,
    prs = 0,
  }: {
    batches: readonly {
      queue: number;
      steps: readonly KeptStep[];
      closing?: { sweep: string } | null;
      agent?: { ended: string | null } | null;
    }[];
    byId: ReadonlyMap<string, WorkGraphNode>;
    controls: readonly QueueControlState[];
    active: (step: string) => boolean;
    jobs: readonly { repoId: string; stepId: string | null; state: string }[];
    prs?: number;
  },
  t: Parameters<typeof overNumberText>[1],
): string | null {
  if (queue <= count) return null;
  const batch = batches.find((b) => b.queue === queue && !(b.closing && b.closing.sweep !== 'open'));
  const steps = batch ? heldSteps(batch.steps, byId) : 0;
  if (!steps && !prs) return null;
  const ids = batch?.steps.map((s) => s.step) ?? [];
  const runs = steps > 0 && laneRuns(ids, { active: ids.find(active), agent: batch?.agent, jobs });
  return overNumberText({ control: controls.find((c) => c.queue === queue)?.control, runs, steps, prs }, t);
}

/**
 * B-612: how many PRs of each queue's done steps are neither merged nor closed, for the queues with any. `prs` are the
 * PRs read from GitHub (null: not read); for one not among them the graph's own open PR counts.
 */
export function landingPrs(
  batches: readonly {
    queue: number;
    steps: readonly { step: string; state: string; pr?: number | null }[];
  }[],
  prs: readonly PrLanding[] | null,
  byId: ReadonlyMap<string, WorkGraphNode>,
): Map<number, number> {
  const status = new Map((prs ?? []).map((p) => [`${p.repo}#${p.number}`, p.status]));
  const open = new Map<number, Set<string>>();
  for (const b of batches)
    for (const s of b.steps) {
      if (s.state !== 'done' || typeof s.pr !== 'number') continue;
      const key = `${s.step.slice(0, s.step.indexOf(':'))}#${s.pr}`;
      const read = status.get(key);
      const lands = read
        ? read !== 'merged' && read !== 'closed'
        : byId.get(s.step)?.prs?.some((p) => p.number === s.pr && p.state === 'open');
      if (lands) open.set(b.queue, (open.get(b.queue) ?? new Set()).add(key));
    }
  return new Map([...open].map(([queue, keys]) => [queue, keys.size]));
}

/**
 * B-505-T04: the steps held by a queue that freezes nothing more (above the count, or stopped), by step: its open
 * batch keeps its open and done steps, and its skipped ones unless it is stopped, as QueueStore's freeze holds them.
 */
export function heldElsewhere(
  current: ReadonlyMap<number, readonly KeptStep[]>,
  queues: number,
  controls: readonly QueueControlState[],
): Map<string, number> {
  const stopped = new Set(controls.filter((c) => c.control === 'stopped').map((c) => c.queue));
  return new Map(
    [...current]
      .filter(([q]) => q > queues || stopped.has(q))
      .flatMap(([q, steps]) => steps.filter((s) => !freeSkip(s, stopped.has(q))).map((s) => [s.step, q] as const)),
  );
}

/**
 * B-602: the open steps a limited queue's frozen batch holds past its limit, by step: `plan` draws them nowhere and no
 * other queue may take them.
 */
export function pastLimit(
  current: ReadonlyMap<number, readonly KeptStep[]>,
  limits: ReadonlyMap<number, number>,
  plan: readonly RiverPlanBatch[],
): Map<string, number> {
  const drawn = new Set(plan.flatMap((b) => b.steps.map((s) => s.id)));
  return new Map(
    [...current]
      .filter(([q]) => limits.has(q))
      .flatMap(([q, steps]) =>
        steps.filter((s) => s.state === 'open' && !drawn.has(s.step)).map((s) => [s.step, q] as const),
      ),
  );
}

/**
 * `rounds` batches per queue at most: round 1 is each queue's batch now, round 2 the next refill, later rounds the
 * future. A later round takes the agent steps whose prerequisites are done or in an earlier round's batch. F-181-T07:
 * a queue's batch kept in NERV's queue state (`current`) is its round 1 while it has an open step, done steps included.
 * B-334: only that batch runs; every other batch is planned and leaves out steps awaiting verification.
 */
export function riverPlan(
  nodes: readonly WorkGraphNode[],
  {
    queues,
    rounds = 4,
    starts = new Map(),
    current = new Map(),
    frozen: frozenAt = new Map(),
    controls = [],
    numbers = new Map(),
    closed = new Map(),
    heldSkips = new Set(),
    landing = new Set(),
    limits = new Map(),
    started = new Set(),
    named = new Map(),
    projects = new Map(),
  }: {
    /** B-445-T04: the steps whose latest skip still holds (heldSkipSteps): no batch of any queue carries or freezes them. */
    heldSkips?: ReadonlySet<string>;
    /** B-612: the queues with a PR still landing (landingPrs): above the number, their finished batch keeps its lane. */
    landing?: ReadonlySet<number>;
    queues: number;
    /** B-434: the queues' stored controls; a stopped queue draws no batch, by its number (a paused one still does). */
    controls?: readonly QueueControlState[];
    rounds?: number;
    starts?: ReadonlyMap<string, number>;
    current?: ReadonlyMap<number, readonly KeptStep[]>;
    /** B-330: each store batch's frozen time (ms), by queue. */
    frozen?: ReadonlyMap<number, number>;
    /** B-435-T02: each queue's latest store batch number, open or closed. */
    numbers?: ReadonlyMap<number, number>;
    /**
     * B-435-T02: each queue's latest store batch once closed (its sweep done or skipped) (servedLanes): its steps leave
     * the lane; as QueueStore.next freezes, its done steps are not work again, its skipped ones go first into its
     * queue's next batch unless skipped twice; other queues' freezes hold them for two rounds and the skips of the batch
     * before for one, as QueueStore.next holds them.
     */
    closed?: ReadonlyMap<number, ClosedLane>;
    /** B-602: the jobs a limited queue may still start, by queue: its batches hold that many steps, its running one's first. */
    limits?: ReadonlyMap<number, number>;
    /** B-602: the steps those queues started already, which count no more. */
    started?: ReadonlySet<string>;
    /** B-602: the steps the owner named for a queue, by queue: its freezes take them first (namedSteps). */
    named?: ReadonlyMap<number, readonly string[]>;
    /** F-185-T78: the only projects a queue takes steps of, by queue. */
    projects?: ReadonlyMap<number, readonly string[]>;
  },
): RiverPlanBatch[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const taken = new Set<string>();
  const holder = new Map<string, string>();
  const plan: RiverPlanBatch[] = [];
  const doneInStore = new Set<string>();
  // B-330: a step its store batch skipped moves on: it is no work left in that batch, never its next step, and
  // (F-185-T16) goes first into its queue's next batch.
  const skipped = new Set<string>();
  const carry = new Map<number, string[]>();
  const isDone = (n: WorkGraphNode) => n.state === 'done' || awaitsVerification(n) || doneInStore.has(n.id);
  const toCheck = new Set<string>(); // F-256-T53: built, and its queue's batch still has to check it: to do, not done.
  const shownDone = (n: WorkGraphNode) => isDone(n) && !toCheck.has(n.id);
  const kept = new Map<number, string[]>();
  // B-368: the store batches whose every step is done or skipped (or done in the graph): finished, sweep or not.
  const ended = new Set<number>();
  const stopped = new Set(controls.filter((c) => c.control === 'stopped').map((c) => c.queue));
  const lanes = Array.from({ length: queues }, (_, i) => i + 1).filter((q) => !stopped.has(q));
  // B-612: a queue above the number, a stopped one too, keeps its lane while its store batch holds open steps or its PRs
  // land, with nothing planned after it.
  const above = [...current]
    .filter(([q, steps]) => q > queues && (heldSteps(steps, byId) > 0 || landing.has(q)))
    .map(([q]) => q)
    .sort((a, b) => a - b);
  const reasons = new Map<string, string>();
  const first = new Map<number, string[]>();
  // Re-review of #1878, as QueueStore.next holds a closed batch's skips (`skips`) and those of its batch before
  // (`before`): another queue's freeze holds both while that batch is its queue's current one (round 1), and its skips
  // still while it is the batch before (round 2); its own queue's next freeze holds only the ones skipped twice
  // (the rest it carries first, or cannot start), and its later freezes hold none.
  const closedSkips = new Map<number, { skips: Set<string>; before: Set<string> }>();
  const elsewhere = heldElsewhere(current, queues, controls);
  /** The steps a freeze of `queue` in `round` may not take because another queue holds them. */
  const heldFrom = (queue: number, round: number) => {
    const out = new Set<string>([...heldSkips, ...elsewhere.keys()]);
    for (const [q, c] of closedSkips) {
      if (q === queue) {
        if (round === 1) c.skips.forEach((id) => out.add(id));
      } else if (round <= 2) {
        c.skips.forEach((id) => out.add(id));
        if (round === 1) c.before.forEach((id) => out.add(id));
      }
    }
    return out;
  };
  for (const [queue, b] of closed) {
    const twice = new Set(b.before);
    b.steps.filter((s) => s.state === 'done').forEach((s) => taken.add(s.step));
    // B-435-T01: a stopped queue's skips are free.
    if (stopped.has(queue)) continue;
    const skips = b.steps.filter((s) => s.state === 'skipped' && byId.has(s.step));
    closedSkips.set(queue, {
      skips: new Set(skips.filter((s) => !freeSkip(s, false)).map((s) => s.step)),
      before: twice,
    });
    first.set(
      queue,
      skips
        .filter((s) => !realSkip(s) || !twice.has(s.step))
        .map((s) => byId.get(s.step)!)
        .filter(
          (n) => !heldSkips.has(n.id) && agentCanStart(n) && !waitsOnPrerequisite(n, byId) && !awaitsVerification(n),
        )
        .map((n) => n.id),
    );
  }
  for (const queue of [...lanes, ...above]) {
    // B-435-T01: a stopped queue's skipped steps are free for the others, and so are those a Stop released (F-251-T01).
    const own = (current.get(queue) ?? []).filter((s) => byId.has(s.step) && !freeSkip(s, stopped.has(queue)));
    own.filter((s) => s.state === 'done').forEach((s) => doneInStore.add(s.step));
    own
      .filter(
        (s) => s.state === 'open' && s.brief?.startsWith('verify and close') && byId.get(s.step)!.state !== 'done',
      )
      .forEach((s) => toCheck.add(s.step));
    own.forEach((s) => s.note && s.state === 'skipped' && reasons.set(s.step, s.note));
    const moved = new Set(own.filter((s) => s.state === 'skipped').map((s) => s.step));
    // B-334: a step awaiting verification still holds its store batch: it shows on no planned batch.
    const held = (n: WorkGraphNode) => !isDone(n) || awaitsVerification(n);
    if (own.some((s) => held(byId.get(s.step)!) && !moved.has(s.step))) {
      kept.set(
        queue,
        own.map((s) => s.step),
      );
      moved.forEach((id) => skipped.add(id));
      carry.set(queue, [...moved]);
      if (own.every((s) => s.state !== 'open' || byId.get(s.step)!.state === 'done')) ended.add(queue);
    }
  }
  const held = new Set([...kept.values()].flat());
  held.forEach((id) => taken.add(id));
  // B-602: a frozen batch shows the open steps its queue will run, up to the limit: those it started, then the ones the
  // supervisor's own choice (nextInQueue) takes one after the other. The rest stay held and are drawn nowhere.
  const left = new Map(limits);
  const hidden = new Set<string>();
  const stopsAfter = new Map<number, number>();
  // F-185-T61: the steps held past the limit, in the queue's order: drawn as a draft of what a Save would start.
  const drafts = new Map<number, string[]>();
  for (const [queue, n] of limits) {
    // B-612: a queue above the number (or stopped) keeps its lane's open steps as they are, with no limit applied.
    if (queue > queues || stopped.has(queue)) continue;
    const own = (kept.get(queue) ?? []).filter((id) => !skipped.has(id) && !shownDone(byId.get(id)!));
    const fresh = own.filter((id) => !started.has(id));
    left.set(queue, Math.max(0, n - fresh.length));
    if (fresh.length <= n) continue;
    const ran = new Set(own.filter((id) => started.has(id)));
    const runs: string[] = [];
    while (runs.length < n) {
      const after = nodes.map((x) => (ran.has(x.id) ? { ...x, state: 'done' as const } : x));
      const batches = new Map([[queue, fresh.filter((id) => !ran.has(id))]]);
      const { step } = nextInQueue(queue, after, { batches, verify: toCheck });
      if (!step) break;
      runs.push(step);
      ran.add(step);
    }
    // With none that can start now, the first ones in its order.
    const over = [...runs, ...fresh.filter((id) => !runs.includes(id))].slice(n);
    over.forEach((id) => hidden.add(id));
    if (!controls.some((c) => c.queue === queue)) drafts.set(queue, over.slice(0, BATCH_SIZE));
    stopsAfter.set(queue, own.length - over.length);
    kept.set(
      queue,
      kept.get(queue)!.filter((id) => !hidden.has(id)),
    );
  }
  const verifying = nodes.filter((n) => awaitsVerification(n)).map((n) => n.id);
  // F-185-T78: the steps of a queue's own projects, and those its freezes leave out.
  const ofProjects = (queue: number) => nodes.filter((n) => projects.get(queue)?.includes(n.repo) ?? true);
  const notFor = (queue: number) => nodes.filter((n) => leftOut(n, projects.get(queue))).map((n) => n.id);
  // B-602: the steps a queue's freeze takes first for the owner naming them; one it had in its last batch is not again.
  const namedFor = (queue: number) =>
    namedSteps(named.get(queue) ?? [], ofProjects(queue), {
      taken: new Set([...taken, ...elsewhere.keys()]),
      earlier: new Set([...(current.get(queue) ?? []), ...(closed.get(queue)?.steps ?? [])].map((s) => s.step)),
    }).steps;
  // The freeze leaves out a step with an open PR; for a queue with a limit it would be the wrong one of few.
  const inPr = nodes.filter((n) => (n.prs ?? []).some((p) => p.state === 'open')).map((n) => n.id);
  const cardOf = (n: WorkGraphNode, next: boolean, skippedHere: boolean): RiverPlanStep => ({
    id: n.id,
    title: n.title,
    area: n.area,
    hours: hoursOf(n),
    next,
    verify: awaitsVerification(n),
    // B-602: a skipped step is not done, whatever the graph says of it.
    done: shownDone(n) && !skippedHere,
    skipped: skippedHere,
    reason: (skippedHere && reasons.get(n.id)) || null,
    waiting: !isDone(n) && !agentCanStart(n),
    owner: isOwnersStep(n),
    ownerKind: n.ownerKind ?? null,
    waitsOnOwner:
      !isOwnersStep(n) &&
      n.dependsOn.some((d) => {
        const p = byId.get(d);
        return !!p && isOwnersStep(p) && !isDone(p);
      }),
    category: n.category,
    tier: n.tier ?? null,
    ...(forSession(n) ? { session: true } : {}),
  });
  for (let round = 1; round <= rounds; round++) {
    // Nothing says when a queue above the number or a step held past its limit ends: what needs them waits too.
    const finished = new Set([...taken].filter((id) => !hidden.has(id) && !elsewhere.has(id)));
    const ready = (n: WorkGraphNode) =>
      n.kind === 'step' &&
      n.state !== 'done' &&
      !isOwnersStep(n) &&
      !forSession(n) &&
      n.block === null &&
      n.dependsOn.every((d) => finished.has(d) || byId.get(d)?.state === 'done');
    const frozen = new Map<number, string[]>();
    for (const queue of round === 1 ? [...lanes, ...above.filter((q) => kept.has(q))] : lanes) {
      // B-334: a planned batch holds only work left, as the store's freeze does since B-323; a step awaiting
      // verification shows only on the store batch that holds it.
      const size = Math.max(0, Math.min(BATCH_SIZE, left.get(queue) ?? BATCH_SIZE));
      const wanted = round > 1 || !kept.has(queue) ? namedFor(queue) : [];
      const out = new Set([...wanted, ...(limits.has(queue) ? inPr : []), ...notFor(queue)]);
      const batch =
        round === 1
          ? (kept.get(queue) ??
            [
              ...wanted,
              ...(first.get(queue) ?? []).filter((id) => !held.has(id) && !out.has(id)),
              // What it takes again first is not fresh as well: a step a Stop released is held by no queue, its own included.
              ...freezeBatch(nodes, {
                taken: new Set([...taken, ...verifying, ...heldFrom(queue, 1), ...out, ...(first.get(queue) ?? [])]),
              }),
            ].slice(0, size))
          : [
              ...wanted,
              ...(round === 2 ? (carry.get(queue) ?? []) : []).filter((id) => {
                const n = byId.get(id)!;
                return !isDone(n) && !forSession(n) && n.block === null && !heldSkips.has(id) && !out.has(id);
              }),
              ...nodes
                .filter(
                  (n) =>
                    !taken.has(n.id) &&
                    !out.has(n.id) &&
                    !heldFrom(queue, round).has(n.id) &&
                    !awaitsVerification(n) &&
                    (agentCanStart(n) || ready(n)),
                )
                .sort(byOrder)
                .map((n) => n.id),
            ].slice(0, size);
      if (!batch.length) continue;
      if (left.has(queue) && !(round === 1 && kept.has(queue))) left.set(queue, left.get(queue)! - batch.length);
      batch.forEach((id) => taken.add(id));
      frozen.set(queue, batch);
    }
    if (!frozen.size) break;
    for (const [queue, batch] of frozen) {
      const id = `q${queue}-b${round}`;
      batch.forEach((s) => holder.set(s, id));
      const unskipped = new Map(
        [...frozen].map(([q, b]) => [q, b.filter((s) => !skipped.has(s) && !doneInStore.has(s))]),
      );
      const next = round === 1 && queue <= queues ? nextInQueue(queue, nodes, { batches: unskipped }).step : null;
      const own = batch.map((s) => byId.get(s)!);
      const open = own.filter((n) => !shownDone(n) && !(round === 1 && skipped.has(n.id)));
      const known = open.map((n) => starts.get(n.id)).filter((t): t is number => t !== undefined);
      plan.push({
        id,
        queue,
        round,
        number: (numbers.get(queue) ?? 0) + round - (kept.has(queue) ? 1 : 0),
        // B-334: only a batch kept in NERV's queue store runs; a queue with none shows its first batch as planned.
        zone: kept.has(queue) && round === 1 ? 'running' : round <= 2 ? 'queued' : 'future',
        status: kept.has(queue) && round === 1 ? (ended.has(queue) ? 'done' : 'running') : 'waiting',
        steps: own.map((n) => cardOf(n, n.id === next, round === 1 && skipped.has(n.id))),
        draft: round === 1 ? (drafts.get(queue) ?? []).map((id) => cardOf(byId.get(id)!, false, false)) : [],
        tier: batchTier(own.filter((n) => !(round === 1 && skipped.has(n.id))).map((n) => n.tier)),
        done: own.filter((n) => shownDone(n) && !(round === 1 && skipped.has(n.id))).length,
        hoursLeft: Math.round(open.reduce((sum, n) => sum + (hoursOf(n) ?? 0), 0) * 10) / 10,
        start: known.length ? Math.min(...known) : null,
        since: kept.has(queue) && round === 1 ? (frozenAt.get(queue) ?? null) : null,
        dependsOn: [],
        needs: [],
        stopsAfter: round === 1 ? (stopsAfter.get(queue) ?? null) : null,
      });
    }
  }
  for (const b of plan) {
    for (const s of b.steps)
      for (const d of byId.get(s.id)!.dependsOn) {
        const h = holder.get(d);
        if (!h || h === b.id) continue;
        const on = byId.get(d);
        if (!s.done && !s.skipped && on && !isDone(on)) b.needs.push({ step: s.id, needs: d, batch: h });
      }
    // Only what is still waited for: a done step in a running batch holds nothing up.
    b.dependsOn = [...new Set(b.needs.map((n) => n.batch))];
  }
  return plan;
}

/** F-181-T43: when a step of the River starts and ends (ms). */
export interface RiverStepTime {
  start: number;
  end: number;
}

/**
 * F-181-T43: the River's times for each queue with a running batch, so its cards, notes and time rail agree with the
 * batches it draws: from `now`, the step its agent runs (`active`, by batch id) first, ending at now plus its hours,
 * then the batch's other open steps in its order, each after the one before, then the queue's later batches the same
 * way, each starting where the one before ends. Within the queue's run: a step that would start at or after the run's
 * end (`ends`, by queue) gets no time, nor anything after it. A queue with no running batch is left to the forecast.
 * B-505-T01: `landing` (hours per repository, F-170-T24's measured median, as the forecast uses it) puts each batch's PR
 * landing after its steps, the longest of its repositories, before the queue's next batch; `ends` (by batch id) is the
 * batch's own end, its landing included. `holds` (by queue, knownWaitEnds) is when a wait the queue knows ends.
 * B-505-T02: `unknown` (unknownWaitQueues) are the queues whose wait has no known end (a drain): they get no
 * times, as a queue with no running batch gets none.
 */
export function riverTimes(
  plan: readonly RiverPlanBatch[],
  active: ReadonlyMap<string, string>,
  now: number,
  ends: ReadonlyMap<number, number> = new Map(),
  {
    landing = new Map(),
    holds = new Map(),
    unknown = new Set(),
  }: {
    landing?: ReadonlyMap<string, number>;
    holds?: ReadonlyMap<number, number>;
    unknown?: ReadonlySet<number>;
  } = {},
): { steps: Map<string, RiverStepTime>; starts: Map<string, number>; ends: Map<string, number> } {
  const steps = new Map<string, RiverStepTime>();
  const starts = new Map<string, number>();
  const batchEnds = new Map<string, number>();
  const timed = new Set(plan.filter((b) => b.zone === 'running' && !unknown.has(b.queue)).map((b) => b.queue));
  for (const queue of timed) {
    const end = ends.get(queue) ?? Infinity;
    let at = Math.max(now, holds.get(queue) ?? now);
    for (const b of plan.filter((x) => x.queue === queue).sort((x, y) => x.round - y.round)) {
      const open = b.steps.filter((s) => !s.done && !s.skipped);
      const first = open.find((s) => s.id === active.get(b.id));
      if (at >= end) break;
      if (b.zone !== 'running') starts.set(b.id, at);
      for (const s of first ? [first, ...open.filter((x) => x !== first)] : open) {
        if (at >= end) break;
        const until = at + (s.hours ?? 0) * 3_600_000;
        steps.set(s.id, { start: at, end: until });
        at = until;
      }
      // A batch cut by the run's end has no end of its own.
      if (!open.length || open.some((s) => !steps.has(s.id))) continue;
      const repos = open.flatMap((s) => (s.id.includes(':') ? [s.id.slice(0, s.id.indexOf(':'))] : []));
      at += Math.max(0, ...repos.map((r) => landing.get(r) ?? 0)) * 3_600_000;
      batchEnds.set(b.id, at);
    }
  }
  return { steps, starts, ends: batchEnds };
}

/**
 * B-505-T01, F-170-T31: a repository's measured landing hours: its own median (`repos`), else the overall one
 * (`overall`, F-170-T24); null while neither is read. The Landing zone's expected merge and the River's times share it.
 */
export function repoLanding(
  repo: string,
  repos: Readonly<Record<string, number | null>> | undefined,
  overall: number | null | undefined,
): number | null {
  const h = repos?.[repo] ?? overall;
  return typeof h === 'number' ? h : null;
}

/**
 * B-505-T01: when each queue's known wait ends (ms, by queue), from GET /api/queues/health: a queue that waits or is
 * idle on the PR limit or a repository lock starts again once a train in flight lands, the first expected merge (its
 * start plus its repository's measured landing hours, as the Landing zone says it), never before now. A queue with
 * neither cause, or no train in flight with a known time, is left out: its wait's end is not known.
 */
export function knownWaitEnds(
  health: readonly { queue: number; state: string; causes: readonly string[] }[],
  trains: readonly { repo: string; landed: boolean; startedAt: string | null }[],
  hours: (repo: string) => number | null,
  now: number,
): Map<number, number> {
  const merges = trains.flatMap((x) => {
    const h = hours(x.repo);
    return !x.landed && x.startedAt && h !== null ? [Date.parse(x.startedAt) + h * 3_600_000] : [];
  });
  const first = merges.length ? Math.max(now, Math.min(...merges)) : null;
  const ends = new Map<number, number>();
  if (first === null) return ends;
  for (const q of health)
    if ((q.state === 'waiting' || q.state === 'idle') && q.causes.some((c) => c === 'pr-limit' || c === 'repo-held'))
      ends.set(q.queue, first);
  return ends;
}

/**
 * B-505-T02: the queues whose wait has no known end (GET /api/queues/health, `noEnd`: a drain). No end is invented for them: the River times none of their batches.
 */
export function unknownWaitQueues(health: readonly { queue: number; noEnd?: string | null }[]): Set<number> {
  return new Set(health.filter((q) => q.noEnd).map((q) => q.queue));
}

/** The distinct blocks open steps reach, in the Workshop order: the blockers on the river's road. */
export function riverBlocks(nodes: readonly WorkGraphNode[]): StepBlock[] {
  const seen = new Map<string, StepBlock>();
  for (const n of [...nodes].sort(byOrder)) {
    if (n.kind !== 'step' || n.state === 'done' || !n.block) continue;
    const key = `${n.block.kind} ${n.block.id}`;
    if (!seen.has(key)) seen.set(key, n.block);
  }
  return [...seen.values()];
}

/** F-181-T31: a finished batch of NERV's queue store (src/queue-store.ts, `past`), as the River reads it. */
export interface PastBatchInput {
  queue: number;
  batch: number;
  ended: string;
  /** F-185-T19: a skipped step's note is its reason. */
  steps: readonly { step: string; state: string; pr: number | null; note?: string | null }[];
}

/** F-181-T31: a merge train of the Landing zone (src/landing-zone.ts), as far as the past needs it. */
export interface PastTrainInput {
  repo: string;
  number: number | null;
  members: readonly number[];
  landed: boolean;
}

/** F-181-T31: a past batch on the River, under the train that carried it (`repo#number`), or none. */
export interface RiverPastBatch {
  /** "q1-p12": queue 1, its store batch 12. */
  id: string;
  queue: number;
  batch: number;
  /** When it ended (ms). */
  ended: number;
  train: string | null;
  done: number;
  total: number;
  /** F-185-T19: a skipped step's reason, else null. */
  steps: { id: string; state: string; reason: string | null }[];
}

/**
 * F-181-T31: each past batch of the River's queues under the landed train that carried most of its PRs (a step's PR
 * is its repository's: "alpha:F-001-T01" with PR 12 is alpha#12), the later train on a tie; null when no landed train
 * carried one. A queue the River does not draw is left out: one above `queues` and not in `above` (B-612).
 */
export function riverPast(
  past: readonly PastBatchInput[],
  trains: readonly PastTrainInput[],
  queues: number,
  above: readonly number[] = [],
): RiverPastBatch[] {
  const landed = trains.filter((t) => t.landed && t.number !== null);
  return past
    .filter((b) => b.queue <= queues || above.includes(b.queue))
    .map((b) => {
      const prs = new Set(
        b.steps.flatMap((s) => (s.pr === null ? [] : [`${s.step.slice(0, s.step.indexOf(':'))}#${s.pr}`])),
      );
      let best: { id: string; count: number; number: number } | null = null;
      for (const t of landed) {
        const count = t.members.filter((m) => prs.has(`${t.repo}#${m}`)).length;
        if (count && (!best || count > best.count || (count === best.count && t.number! > best.number)))
          best = { id: `${t.repo}#${t.number}`, count, number: t.number! };
      }
      return {
        id: `q${b.queue}-p${b.batch}`,
        queue: b.queue,
        batch: b.batch,
        ended: Date.parse(b.ended),
        train: best?.id ?? null,
        done: b.steps.filter((s) => s.state === 'done').length,
        total: b.steps.length,
        steps: b.steps.map((s) => ({
          id: s.step,
          state: s.state,
          reason: s.state === 'skipped' ? (s.note ?? null) : null,
        })),
      };
    });
}

/** F-185-T19: a store batch the River draws, by its River id, for the skipped steps its next batch carried. */
export interface CarryBatch {
  id: string;
  queue: number;
  batch: number;
  steps: readonly { step: string; state: string; note?: string | null }[];
}

/** F-185-T19: where a step went (`to`, the next batch's River id) or came from (`from`, with that skip's reason). */
export interface StepCarry {
  from?: { batch: string; reason: string | null };
  to?: string;
}

/**
 * F-185-T19: a step skipped in a store batch and taken by its queue's next batch links the two: the skipped one names
 * where it went, the carried one where it came from and why it was skipped there. By River batch id, then step.
 */
export function riverCarries(batches: readonly CarryBatch[]): Map<string, Map<string, StepCarry>> {
  const out = new Map<string, Map<string, StepCarry>>();
  const at = (batch: string, step: string) => {
    const steps = out.get(batch) ?? new Map<string, StepCarry>();
    out.set(batch, steps);
    const carry = steps.get(step) ?? {};
    steps.set(step, carry);
    return carry;
  };
  for (const b of batches) {
    const next = batches.find((n) => n.queue === b.queue && n.batch === b.batch + 1);
    if (!next) continue;
    for (const s of b.steps) {
      if (s.state !== 'skipped' || !next.steps.some((n) => n.step === s.step)) continue;
      at(b.id, s.step).to = next.id;
      at(next.id, s.step).from = { batch: b.id, reason: s.note ?? null };
    }
  }
  return out;
}

/** F-181-T09: where a searched step is on the river: its batch, and the open work its queue does before it. */
export interface RiverFound {
  batch: string;
  step: string;
  /** Open hours before it: the earlier batches of its queue, then the open steps before it in its own batch. */
  hours: number;
  /** The earlier batches of its queue. */
  batches: number;
}

/** F-181-T09: the step whose ID ("repo:F-001-T01" or "F-001-T01", any case) is `query`, or null. */
export function riverFind(plan: readonly RiverPlanBatch[], query: string): RiverFound | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const matches = (id: string) => id.toLowerCase() === q || id.slice(id.indexOf(':') + 1).toLowerCase() === q;
  const batch = plan.find((b) => b.steps.some((s) => matches(s.id)));
  if (!batch) return null;
  const earlier = plan.filter((b) => b.queue === batch.queue && b.round < batch.round);
  const at = batch.steps.findIndex((s) => matches(s.id));
  const own = batch.steps.slice(0, at).filter((s) => !s.done);
  const hours = earlier.reduce((sum, b) => sum + b.hoursLeft, 0) + own.reduce((sum, s) => sum + (s.hours ?? 0), 0);
  return { batch: batch.id, step: batch.steps[at]!.id, hours: Math.round(hours * 10) / 10, batches: earlier.length };
}

/** F-181-T14: a pool group's estimate label, from the step's forecast start: today, tomorrow, a day this week, then less precise. */
export type PoolBucket = 'today' | 'tomorrow' | 'day' | 'next-week' | 'week' | 'month' | 'all' | 'later' | 'session';
/** B-351, F-238-T09: what the pool is grouped by, picked on its own head (bx-river's groupBy). */
export type PoolGroupBy = 'day' | 'week' | 'month' | 'all';

export interface RiverPoolPlanStep {
  id: string;
  title: string;
  area: string;
  hours: number | null;
  owner: boolean;
  /** F-178-T10: the owner step's kind (procedure, decision), for its face and words; null for any other step. */
  ownerKind: string | null;
  /** The batches (their ids) and pool steps (their ids) it needs: a line to its chip starts at each. */
  dependsOn: string[];
  /** F-238-T11: which open step it needs in each of them, as RiverPlanBatch.needs: why each line is there. */
  needs: { step: string; needs: string; batch: string }[];
  /** B-505-T03: the queue with no known end that holds it or that it waits on (noEndSteps); null when it has a day. */
  noEnd: number | null;
}

export interface RiverPoolPlanGroup {
  /**
   * "today", "tomorrow", "day-2026-12-15", "next-week" or "later" at Day; "week-2026-12-13" (from its first day),
   * "month-2026-12" or "all" at the wider groupings (B-351).
   */
  id: string;
  bucket: PoolBucket;
  /** The earliest forecast start of its steps (ms), or null when none has one. */
  at: number | null;
  /** Its local day (YYYY-MM-DD) for today, tomorrow and a day, its first day for a week or month; null otherwise. */
  day: string | null;
  /** B-351: the last day (YYYY-MM-DD) of a week or month group; null otherwise. */
  until: string | null;
  /** Next week and later fold to their count: further down, less detail. */
  folded: boolean;
  steps: RiverPoolPlanStep[];
}

export interface RiverPoolPlanMilestone {
  /** "area alpha:river" or "feature alpha:F-001". */
  id: string;
  kind: 'area' | 'feature';
  ref: string;
  /** The last landing (median) of its open steps (ms); null while one of them has no day (`noEnd`, its queue). */
  at: number | null;
  noEnd: number | null;
  /** The pool group it sits under: its own bucket's, else the next one down, else the last. */
  group: string;
  /** F-181-T28: the pool steps it waits on (its area's or feature's open steps in no batch), in Workshop order. */
  steps: string[];
}

const DAY_MS = 86_400_000;
/** Days from `now`'s local day to `t`'s: 0 today, 1 tomorrow. */
const daysFrom = (now: number, t: number) =>
  Math.round((Date.parse(isoDay(t) + 'T12:00:00') - Date.parse(isoDay(now) + 'T12:00:00')) / DAY_MS);

function bucketOf(now: number, t: number | null): { id: string; bucket: PoolBucket; rank: number; day: string | null } {
  const days = t === null ? Infinity : Math.max(0, daysFrom(now, t));
  if (days === 0) return { id: 'today', bucket: 'today', rank: 0, day: isoDay(now) };
  if (days === 1) return { id: 'tomorrow', bucket: 'tomorrow', rank: 1, day: isoDay(t!) };
  if (days < 7) return { id: `day-${isoDay(t!)}`, bucket: 'day', rank: days, day: isoDay(t!) };
  if (days < 14) return { id: 'next-week', bucket: 'next-week', rank: 7, day: null };
  return { id: 'later', bucket: 'later', rank: 14, day: null };
}

interface Bucket {
  id: string;
  bucket: PoolBucket;
  rank: number;
  day: string | null;
  until: string | null;
}
const LATER: Bucket = { id: 'later', bucket: 'later', rank: Number.MAX_SAFE_INTEGER, day: null, until: null };
/** F-185-T69: no queue starts these, so no time stands over them: a group of its own, the last. */
const SESSION: Bucket = { ...LATER, id: 'session', bucket: 'session', rank: Infinity };
/** The month (YYYY-MM) `by` months after `month`, and its first and last days. */
function monthSpan(month: string, by: number): { key: string; day: string; until: string } {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y!, m! - 1 + by, 1));
  const last = new Date(Date.UTC(y!, m! + by, 0));
  const day = first.toISOString().slice(0, 10);
  return { key: day.slice(0, 7), day, until: last.toISOString().slice(0, 10) };
}
/** B-351: the group of a forecast start `t` by `by`: Day keeps F-181-T14's buckets, the wider ones span weeks or months. */
function groupBucket(now: number, t: number | null, by: PoolGroupBy): Bucket {
  if (by === 'day') return { ...bucketOf(now, t), until: null };
  if (t === null) return LATER;
  const days = Math.max(0, daysFrom(now, t));
  if (by === 'all') return { id: 'all', bucket: 'all', rank: 0, day: null, until: null };
  if (by === 'week') {
    const k = Math.floor(days / 7);
    const shift = (n: number) => isoDay(Date.parse(isoDay(now) + 'T12:00:00') + n * DAY_MS);
    const day = shift(7 * k);
    return { id: `week-${day}`, bucket: 'week', rank: k, day, until: shift(7 * k + 6) };
  }
  const here = isoDay(now).slice(0, 7);
  const there = isoDay(Math.max(now, t)).slice(0, 7);
  const months =
    (Number(there.slice(0, 4)) - Number(here.slice(0, 4))) * 12 + Number(there.slice(5)) - Number(here.slice(5));
  const span = monthSpan(here, months);
  return { id: `month-${span.key}`, bucket: 'month', rank: months, day: span.day, until: span.until };
}

/**
 * B-435-T03 (owner 2026-12-17, "why minimized days still show tasks?"): the milestones the pool draws: those under an
 * open group (`open`, else every group not folded) at Day and Week; the wider ones fold every group to its count and
 * keep their milestones.
 */
export function openMilestones<M extends { group: string }>(
  milestones: readonly M[],
  groups: readonly { id: string; folded: boolean }[],
  open: readonly string[] | null,
  groupBy: PoolGroupBy,
): M[] {
  if (groupBy !== 'day' && groupBy !== 'week') return [...milestones];
  const ids = new Set(open ?? groups.filter((g) => !g.folded).map((g) => g.id));
  return milestones.filter((m) => ids.has(m.group));
}

/**
 * F-181-T44 (owner rule, F-181-T36): the open steps a feature needs before the future draws its milestone.
 */
export const MILESTONE_FEATURE_STEPS = 5;

/**
 * F-181-T14 (river v2, docs/design/river-v2.md, second pass): the river's pool under the queues: the open steps in no
 * batch of `plan` (owner steps too; not blocked, awaiting verification or `parked`), in Workshop order under estimate
 * labels from their forecast start, each with the batches and pool steps it needs; and the milestones (an area whose
 * open steps all land, or a feature with at least MILESTONE_FEATURE_STEPS open steps) under the group where the
 * forecast places their last landing. B-505-T03: what waits on a queue with no known end (`noEnd`, noEndSteps) has no
 * day: it stands under "later".
 */
export function riverPool(
  nodes: readonly WorkGraphNode[],
  plan: readonly { id: string; steps: readonly { id: string; done?: boolean }[] }[],
  items: readonly Pick<ForecastItem, 'id' | 'start' | 'workEnd' | 'wait'>[],
  now: number,
  parked: readonly string[],
  groupBy: PoolGroupBy = 'day',
  noEnd: ReadonlyMap<string, number> = new Map(),
  /** B-602: the steps a queue holds past its limit (pastLimit): not free, so not in the pool. */
  held: ReadonlyMap<string, number> = new Map(),
): { groups: RiverPoolPlanGroup[]; milestones: RiverPoolPlanMilestone[]; parked: string[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const holder = new Map(plan.flatMap((b) => b.steps.map((s) => [s.id, b.id] as const)));
  const done = new Set(plan.flatMap((b) => b.steps.flatMap((s) => (s.done ? [s.id] : []))));
  const item = new Map(items.map((i) => [i.id, i]));
  const parkedSet = new Set(parked);
  const open = nodes
    .filter(
      (n) =>
        n.kind === 'step' &&
        n.state !== 'done' &&
        n.block === null &&
        !awaitsVerification(n) &&
        !holder.has(n.id) &&
        !held.has(n.id) &&
        !parkedSet.has(n.id),
    )
    .sort(byOrder);
  const inPool = new Set(open.map((n) => n.id));
  const groups = new Map<string, RiverPoolPlanGroup & { rank: number }>();
  for (const n of open) {
    const start = forSession(n) || noEnd.has(n.id) ? null : (item.get(n.id)?.start ?? null);
    const b = forSession(n) ? SESSION : groupBucket(now, start, groupBy);
    const g = groups.get(b.id) ?? {
      id: b.id,
      bucket: b.bucket,
      rank: b.rank,
      at: null,
      day: b.day,
      until: b.until,
      // Further down, less detail: at Day next week and later, at a wider one every group after the first.
      folded: b.bucket === 'next-week' || b.bucket === 'later' || (groupBy !== 'day' && b.rank > 0),
      steps: [],
    };
    if (start !== null) g.at = g.at === null ? start : Math.min(g.at, start);
    const needs = n.dependsOn.flatMap((d) => {
      const from = done.has(d) ? undefined : (holder.get(d) ?? (inPool.has(d) ? d : undefined));
      return from ? [{ step: n.id, needs: d, batch: from }] : [];
    });
    g.steps.push({
      id: n.id,
      title: n.title,
      area: n.area,
      hours: hoursOf(n),
      owner: isOwnersStep(n),
      ownerKind: n.ownerKind ?? null,
      dependsOn: [...new Set(needs.map((x) => x.batch))],
      needs,
      noEnd: noEnd.get(n.id) ?? null,
    });
    groups.set(b.id, g);
  }
  const ordered = [...groups.values()].sort((a, b) => a.rank - b.rank);
  const ends = new Map<string, Omit<RiverPoolPlanMilestone, 'id' | 'group'>>();
  const openSteps = new Map<string, number>();
  for (const n of nodes)
    if (n.kind === 'step' && n.state !== 'done' && n.parent !== null) {
      const ref = `${n.repo}:${n.parent}`;
      openSteps.set(ref, (openSteps.get(ref) ?? 0) + 1);
    }
  for (const n of nodes) {
    const i = item.get(n.id);
    if (!i || n.kind !== 'step' || n.state === 'done') continue;
    const refs: ['area' | 'feature', string | null][] = [
      ['area', n.area === 'misc' ? null : `${n.repo}:${n.area}`],
      [
        'feature',
        n.parent === null || (openSteps.get(`${n.repo}:${n.parent}`) ?? 0) < MILESTONE_FEATURE_STEPS
          ? null
          : `${n.repo}:${n.parent}`,
      ],
    ];
    for (const [kind, ref] of refs) {
      if (ref === null) continue;
      const key = `${kind} ${ref}`;
      const was = ends.get(key) ?? { kind, ref, at: landsAt(i), noEnd: null, steps: [] };
      const queue = was.noEnd ?? noEnd.get(n.id) ?? null;
      ends.set(key, { ...was, noEnd: queue, at: queue === null ? Math.max(was.at!, landsAt(i)) : null });
    }
  }
  for (const n of open) {
    for (const key of [`area ${n.repo}:${n.area}`, `feature ${n.repo}:${n.parent}`]) ends.get(key)?.steps.push(n.id);
  }
  // A milestone has a time or a queue it waits for, so never the steps for a session, which have neither.
  const timed = ordered.filter((g) => g.bucket !== 'session');
  const milestones = [...ends]
    .flatMap(([id, m]) => {
      const rank = groupBucket(now, m.at, groupBy).rank;
      const group = timed.find((g) => g.rank >= rank) ?? timed.at(-1);
      return group ? [{ id, ...m, group: group.id }] : [];
    })
    .sort((a, b) => (a.at ?? Number.MAX_VALUE) - (b.at ?? Number.MAX_VALUE) || a.id.localeCompare(b.id));
  return {
    groups: ordered.map(({ rank: _rank, ...g }) => g),
    milestones,
    parked: parked.filter((id) => byId.has(id)),
  };
}
