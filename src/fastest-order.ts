/**
 * F-170-T20 (owner 2026-12-09, "can have a reorganize for best overall delivery?"): Fastest order proposes positions
 * that end a goal the owner picks soonest: the longest remaining chains first (the owner's steps first at an equal
 * chain), never a step before its prerequisite. The area order is kept unless the owner lets it move. It is offered
 * for a goal only, never as the default order (🚦 Coordinator:B-020 keeps the area order with blockers pulled forward).
 * Plain TypeScript, no I/O.
 */
import { isoDay, landsHigh, stepHours, type Forecast } from './forecast.ts';
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { orderItemOf } from './workshop-order.ts';
import type { Positions } from './workshop-positions.ts';

const DAY = 86_400_000;

/** What the order should end soonest: everything, one area ("repo:area") or one record ("repo:F-001"). */
export type FastestGoal = { kind: 'all' } | { kind: 'area'; ref: string } | { kind: 'record'; ref: string };

export interface FastestProposal {
  positions: Positions;
  areaOrder: string[];
  /** The steps the proposal adds to Now (F-170-T28). */
  pinned: string[];
}

const areaRef = (n: Pick<WorkGraphNode, 'repo' | 'area'>) => `${n.repo}:${n.area}`;

/**
 * The coordinator's placement (coordinator:F-035-T06), applied to positions that are not committed yet: the Now pins,
 * then area by area in the area order (areas it does not list last, by name), each area by its positions, then by ID.
 * Done steps keep no placement.
 */
export function placeByPositions(
  nodes: readonly WorkGraphNode[],
  positions: Positions,
  areaOrder: readonly string[],
): WorkGraphNode[] {
  const open = nodes.filter((n) => n.kind === 'step' && n.state !== 'done');
  const now = new Map(positions.now.map((id, i) => [id, i]));
  const areaAt = (ref: string) => {
    const i = areaOrder.indexOf(ref);
    return i === -1 ? Infinity : i;
  };
  const at = (n: WorkGraphNode) => {
    const i = (positions.areas[areaRef(n)] ?? []).indexOf(n.id);
    return i === -1 ? Infinity : i;
  };
  const sorted = [...open].sort(
    (a, b) =>
      (now.get(a.id) ?? Infinity) - (now.get(b.id) ?? Infinity) ||
      areaAt(areaRef(a)) - areaAt(areaRef(b)) ||
      areaRef(a).localeCompare(areaRef(b)) ||
      at(a) - at(b) ||
      a.id.localeCompare(b.id),
  );
  const placement = new Map(sorted.map((n, i) => [n.id, i + 1]));
  return nodes.map((n) => ({ ...n, placement: placement.get(n.id) ?? null }));
}

/** A step belongs to the goal: everything, its area, or its record. */
export function inGoal(n: WorkGraphNode, goal: FastestGoal): boolean {
  if (goal.kind === 'all') return true;
  return goal.kind === 'area' ? areaRef(n) === goal.ref : orderItemOf(n, new Set([goal.ref])) === goal.ref;
}

/** The days the goal's last open step lands sooner with the proposal (negative: later), one decimal. */
export function goalDaysGained(nodes: readonly WorkGraphNode[], goal: FastestGoal, before: Forecast, after: Forecast) {
  const ids = new Set(nodes.filter((n) => inGoal(n, goal)).map((n) => n.id));
  const end = (f: Forecast) => Math.max(0, ...f.items.filter((i) => ids.has(i.id)).map(landsHigh));
  return oneDecimal((end(before) - end(after)) / DAY);
}

const oneDecimal = (days: number) => (Math.sign(days) * Math.round(Math.abs(days) * 10)) / 10;

/** The proposal: the goal's steps and their unfinished prerequisites first in their areas, longest chain first. */
export function fastestOrder(
  nodes: readonly WorkGraphNode[],
  positions: Positions,
  areaOrder: readonly string[],
  goal: FastestGoal,
  moveAreas: boolean,
): FastestProposal {
  const open = new Map(nodes.filter((n) => n.kind === 'step' && n.state !== 'done').map((n) => [n.id, n]));
  const scope = new Set<string>();
  const pull = (id: string) => {
    const n = open.get(id);
    if (!n || scope.has(id)) return;
    scope.add(id);
    n.dependsOn.forEach(pull);
  };
  for (const n of open.values()) if (inGoal(n, goal)) pull(n.id);
  // The longest chain of remaining hours from a step to the end of the goal, through the steps that wait on it.
  const tail = new Map<string, number>();
  const chain = (id: string, seen: Set<string>): number => {
    if (tail.has(id)) return tail.get(id)!;
    const n = open.get(id)!;
    seen.add(id);
    const next = n.unlocks.filter((u) => scope.has(u) && !seen.has(u)).map((u) => chain(u, seen));
    seen.delete(id);
    const t = (stepHours(n) ?? 0) + Math.max(0, ...next);
    tail.set(id, t);
    return t;
  };
  for (const id of scope) chain(id, new Set());
  const ahead = (a: WorkGraphNode, b: WorkGraphNode) =>
    tail.get(b.id)! - tail.get(a.id)! || Number(isOwnersStep(b)) - Number(isOwnersStep(a)) || a.id.localeCompare(b.id);

  const areas = { ...positions.areas };
  for (const ref of new Set([...scope].map((id) => areaRef(open.get(id)!)))) {
    const old = positions.areas[ref] ?? [];
    const at = (id: string) => (old.indexOf(id) === -1 ? Infinity : old.indexOf(id));
    const lane = [...open.values()]
      .filter((n) => areaRef(n) === ref)
      .sort((a, b) => at(a.id) - at(b.id) || a.id.localeCompare(b.id));
    // Highest chain first among the steps whose prerequisites in this area are already placed.
    const waiting = lane.filter((n) => scope.has(n.id));
    const first: string[] = [];
    while (waiting.length) {
      const ready = waiting.filter((n) => n.dependsOn.every((d) => !waiting.some((w) => w.id === d)));
      const pick = (ready.length ? ready : waiting).sort(ahead)[0]!;
      first.push(pick.id);
      waiting.splice(waiting.indexOf(pick), 1);
    }
    areas[ref] = [...first, ...lane.map((n) => n.id).filter((id) => !scope.has(id))];
  }

  let order = [...areaOrder];
  if (moveAreas) {
    const longest = new Map<string, number>();
    for (const id of scope) {
      const ref = areaRef(open.get(id)!);
      longest.set(ref, Math.max(longest.get(ref) ?? 0, tail.get(id)!));
    }
    const moved = [...longest.keys()].sort(
      (a, b) =>
        longest.get(b)! - longest.get(a)! ||
        (order.indexOf(a) === -1 ? Infinity : order.indexOf(a)) -
          (order.indexOf(b) === -1 ? Infinity : order.indexOf(b)),
    );
    order = [...moved, ...order.filter((ref) => !longest.has(ref))];
  }
  // F-170-T28: when the order may move, the head of each area's longest chain is also pinned in Now, the owner's first.
  const pinned: string[] = [];
  if (moveAreas) {
    const heads = new Map<string, WorkGraphNode>();
    for (const id of scope) {
      const n = open.get(id)!;
      if (n.dependsOn.some((d) => scope.has(d)) || positions.now.includes(id)) continue;
      const best = heads.get(areaRef(n));
      if (!best || ahead(n, best) < 0) heads.set(areaRef(n), n);
    }
    pinned.push(
      ...[...heads.values()]
        .sort((a, b) => Number(isOwnersStep(b)) - Number(isOwnersStep(a)) || ahead(a, b))
        .map((n) => n.id),
    );
  }
  return { positions: { now: [...positions.now, ...pinned], areas }, areaOrder: order, pinned };
}

/** An area's landing before and after the proposal, and the days it gains (negative: it lands later). */
export interface AreaGain {
  area: string;
  before: string;
  after: string;
  days: number;
}

/** Each area's last landing (high end) in both forecasts, in the proposal's order; one decimal of a day. */
export function daysGained(before: Forecast, after: Forecast): AreaGain[] {
  const ends = (f: Forecast) => {
    const out = new Map<string, number>();
    for (const i of f.items) {
      const ref = `${i.id.slice(0, i.id.indexOf(':'))}:${i.area}`;
      out.set(ref, Math.max(out.get(ref) ?? 0, landsHigh(i)));
    }
    return out;
  };
  const was = ends(before);
  return [...ends(after)].map(([area, end]) => {
    const old = was.get(area) ?? end;
    return { area, before: isoDay(old), after: isoDay(end), days: oneDecimal((old - end) / DAY) };
  });
}
