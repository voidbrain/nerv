/**
 * F-181-T03: the batch river's plan (docs/design/batch-river.md, layout A). Each queue's closed batch now, frozen from
 * the Workshop order as src/queues.ts freezes it (F-164-T12), runs; the batches its refill would make after it come
 * next, each taking the steps the earlier batches finish. Plain TypeScript, no I/O.
 */
import { isoDay, type Forecast } from './forecast.ts';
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
}

export interface RiverPlanBatch {
  /** "q1-b2": queue 1, its second batch from now. */
  id: string;
  queue: number;
  round: number;
  zone: 'running' | 'queued' | 'future';
  status: 'running' | 'waiting';
  steps: RiverPlanStep[];
  hoursLeft: number;
  /** The earliest forecast start of its steps (ms), or null when the forecast has none. */
  start: number | null;
  /** The batches that hold a prerequisite of one of its steps. */
  dependsOn: string[];
}

const byOrder = (a: WorkGraphNode, b: WorkGraphNode) =>
  (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id);

const hoursOf = (n: WorkGraphNode) => n.remainingHours ?? n.agentHours;

/**
 * `rounds` batches per queue at most: round 1 is each queue's batch now, round 2 the next refill, later rounds the
 * future. A later round takes the agent steps whose prerequisites are done or in an earlier round's batch.
 */
export function riverPlan(
  nodes: readonly WorkGraphNode[],
  { queues, rounds = 4, starts = new Map() }: { queues: number; rounds?: number; starts?: ReadonlyMap<string, number> },
): RiverPlanBatch[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const taken = new Set<string>();
  const holder = new Map<string, string>();
  const plan: RiverPlanBatch[] = [];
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
      const batch =
        round === 1
          ? freezeBatch(nodes, { taken })
          : nodes
              .filter((n) => !taken.has(n.id) && (agentCanStart(n) || ready(n)))
              .sort(byOrder)
              .slice(0, BATCH_SIZE)
              .map((n) => n.id);
      if (!batch.length) continue;
      batch.forEach((id) => taken.add(id));
      frozen.set(queue, batch);
    }
    if (!frozen.size) break;
    for (const [queue, batch] of frozen) {
      const id = `q${queue}-b${round}`;
      batch.forEach((s) => holder.set(s, id));
      const next = round === 1 ? nextInQueue(queue, nodes, { batches: frozen, running: new Map() }).step : null;
      const own = batch.map((s) => byId.get(s)!);
      const known = own.map((n) => starts.get(n.id)).filter((t): t is number => t !== undefined);
      plan.push({
        id,
        queue,
        round,
        zone: round === 1 ? 'running' : round === 2 ? 'queued' : 'future',
        status: round === 1 ? 'running' : 'waiting',
        steps: own.map((n) => ({
          id: n.id,
          title: n.title,
          area: n.area,
          hours: hoursOf(n),
          next: n.id === next,
          verify: awaitsVerification(n),
        })),
        hoursLeft: Math.round(own.reduce((sum, n) => sum + (hoursOf(n) ?? 0), 0) * 10) / 10,
        start: known.length ? Math.min(...known) : null,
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

/** F-181-T05: one day of the river's future zone. */
export interface RiverDayPlan {
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  /** The future batches that start that day. */
  batches: string[];
  /** The night run's hours used and left; null when the night queue is off. */
  night: { used: number; free: number } | null;
  /** The owner's session that day, if the forecast proposes or keeps one. */
  session: { minutes: number; confirmed: boolean } | null;
}

/**
 * F-181-T05: the future zone by day, from today for `count` days: each day's future batches (by forecast start), its
 * night with the hours its queue still has free (`perNight` is the night queue's hours, null when it is off) and its
 * owner session.
 */
export function riverDays(
  batches: readonly { id: string; zone: string; start: number | null }[],
  forecast: Pick<Forecast, 'nights' | 'sessions'>,
  { now, perNight, count }: { now: number; perNight: number | null; count: number },
): RiverDayPlan[] {
  const today = new Date(now);
  return Array.from({ length: count }, (_, i) => {
    const day = isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i).getTime());
    const used = forecast.nights.find((n) => n.day === day)?.hours ?? 0;
    const session = forecast.sessions.find((s) => s.day === day);
    return {
      day,
      batches: batches
        .filter((b) => b.zone === 'future' && b.start !== null && isoDay(b.start) === day)
        .map((b) => b.id),
      night: perNight === null ? null : { used, free: Math.max(0, Math.round((perNight - used) * 10) / 10) },
      session: session ? { minutes: session.minutes, confirmed: session.confirmed } : null,
    };
  });
}
