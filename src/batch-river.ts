/**
 * F-181-T03: the batch river's plan (docs/design/batch-river.md, layout A). Each queue's closed batch now, frozen from
 * the Workshop order as src/queues.ts freezes it (F-164-T12), runs; the batches its refill would make after it come
 * next, each taking the steps the earlier batches finish. Plain TypeScript, no I/O.
 */
import { agentCanStart, isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification, BATCH_SIZE, freezeBatch, nextInQueue } from './queues.ts';
import type { StepBlock } from './workshop-runway.ts';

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
  /** F-181-T07: it cannot start yet, its prerequisites not done: a hatched gene. */
  waiting: boolean;
  /** F-181-T16: the owner's step (🧑 on its icon). */
  owner: boolean;
  /** F-181-T16: an agent step with an open owner step among its prerequisites: it waits on the owner. */
  waitsOnOwner: boolean;
}

export interface RiverPlanBatch {
  /** "q1-b2": queue 1, its second batch from now. */
  id: string;
  queue: number;
  round: number;
  zone: 'running' | 'queued' | 'future';
  status: 'running' | 'waiting';
  steps: RiverPlanStep[];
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
}

const byOrder = (a: WorkGraphNode, b: WorkGraphNode) =>
  (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);

const hoursOf = (n: WorkGraphNode) => n.remainingHours ?? n.agentHours;

/** F-181-T07: a step of a queue's batch as NERV's queue state keeps it (src/queue-store.ts). */
export interface KeptStep {
  step: string;
  state: string;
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
  }: {
    queues: number;
    rounds?: number;
    starts?: ReadonlyMap<string, number>;
    current?: ReadonlyMap<number, readonly KeptStep[]>;
    /** B-330: each store batch's frozen time (ms), by queue. */
    frozen?: ReadonlyMap<number, number>;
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
  const kept = new Map<number, string[]>();
  for (let queue = 1; queue <= queues; queue++) {
    const own = (current.get(queue) ?? []).filter((s) => byId.has(s.step));
    own.filter((s) => s.state === 'done').forEach((s) => doneInStore.add(s.step));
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
    }
  }
  [...kept.values()].flat().forEach((id) => taken.add(id));
  const verifying = nodes.filter((n) => awaitsVerification(n)).map((n) => n.id);
  for (let round = 1; round <= rounds; round++) {
    const finished = new Set(taken);
    const ready = (n: WorkGraphNode) =>
      n.kind === 'step' &&
      n.state !== 'done' &&
      !isOwnersStep(n) &&
      n.block === null &&
      n.dependsOn.every((d) => finished.has(d) || byId.get(d)?.state === 'done');
    const frozen = new Map<number, string[]>();
    for (let queue = 1; queue <= queues; queue++) {
      // B-334: a planned batch holds only work left, as the store's freeze does since B-323; a step awaiting
      // verification shows only on the store batch that holds it.
      const batch =
        round === 1
          ? (kept.get(queue) ?? freezeBatch(nodes, { taken: new Set([...taken, ...verifying]) }))
          : [
              ...(round === 2 ? (carry.get(queue) ?? []) : []).filter((id) => {
                const n = byId.get(id)!;
                return !isDone(n) && n.block === null;
              }),
              ...nodes
                .filter((n) => !taken.has(n.id) && !awaitsVerification(n) && (agentCanStart(n) || ready(n)))
                .sort(byOrder)
                .map((n) => n.id),
            ].slice(0, BATCH_SIZE);
      if (!batch.length) continue;
      batch.forEach((id) => taken.add(id));
      frozen.set(queue, batch);
    }
    if (!frozen.size) break;
    for (const [queue, batch] of frozen) {
      const id = `q${queue}-b${round}`;
      batch.forEach((s) => holder.set(s, id));
      const unskipped = new Map([...frozen].map(([q, b]) => [q, b.filter((s) => !skipped.has(s))]));
      const next = round === 1 ? nextInQueue(queue, nodes, { batches: unskipped, running: new Map() }).step : null;
      const own = batch.map((s) => byId.get(s)!);
      const open = own.filter((n) => !isDone(n) && !(round === 1 && skipped.has(n.id)));
      const known = open.map((n) => starts.get(n.id)).filter((t): t is number => t !== undefined);
      plan.push({
        id,
        queue,
        round,
        // B-334: only a batch kept in NERV's queue store runs; a queue with none shows its first batch as planned.
        zone: kept.has(queue) && round === 1 ? 'running' : round <= 2 ? 'queued' : 'future',
        status: kept.has(queue) && round === 1 ? 'running' : 'waiting',
        steps: own.map((n) => ({
          id: n.id,
          title: n.title,
          area: n.area,
          hours: hoursOf(n),
          next: n.id === next,
          verify: awaitsVerification(n),
          done: isDone(n),
          waiting: !isDone(n) && !agentCanStart(n),
          owner: isOwnersStep(n),
          waitsOnOwner:
            !isOwnersStep(n) &&
            n.dependsOn.some((d) => {
              const p = byId.get(d);
              return !!p && isOwnersStep(p) && !isDone(p);
            }),
        })),
        done: own.filter((n) => isDone(n)).length,
        hoursLeft: Math.round(open.reduce((sum, n) => sum + (hoursOf(n) ?? 0), 0) * 10) / 10,
        start: known.length ? Math.min(...known) : null,
        since: kept.has(queue) && round === 1 ? (frozenAt.get(queue) ?? null) : null,
        dependsOn: [],
      });
    }
  }
  for (const b of plan) {
    const needs = new Set<string>();
    for (const s of b.steps)
      for (const d of byId.get(s.id)!.dependsOn) {
        const h = holder.get(d);
        if (h && h !== b.id) needs.add(h);
      }
    b.dependsOn = [...needs];
  }
  return plan;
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
