/**
 * F-164-T13: the Workshop's selection and its bulk actions, pure parts. Shift-click picks the range between the last
 * picked step and the clicked one in queue order; the bar totals the selection's agent and owner hours and its forecast
 * finish; a bulk action moves every selected step to one queue, parks or unparks them all in one positions draft, so
 * they reach the coordinator as one batched PR behind the Orange card. No framework.
 */
import { landsHigh, type ForecastItem } from './forecast.ts';
import { isOwnersStep } from './live-index.ts';
import type { Positions } from './workshop-positions.ts';

/**
 * A pick on step `id`: alone it toggles the step; with `range` (Shift) it adds every step from the last picked one to
 * `id` in `order`, in that direction. With no step picked yet, or either end outside `order`, a range is a toggle.
 */
export function selectionAfterPick(
  picked: readonly string[],
  id: string,
  range: boolean,
  order: readonly string[],
): string[] {
  const anchor = picked.at(-1);
  const from = anchor === undefined ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (!range || from === -1 || to === -1) return picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
  const span = from <= to ? order.slice(from, to + 1) : order.slice(to, from + 1).reverse();
  return [...picked, ...span.filter((x) => !picked.includes(x))];
}

/** The open steps of the picked areas ("repo:area"), in `order`, for "Select their steps". */
export function openStepsOfAreas(
  nodes: readonly { id: string; repo: string; area: string; state: string }[],
  areas: readonly string[],
  order: readonly string[],
): string[] {
  const want = new Set(areas);
  const open = new Set(nodes.filter((n) => n.state !== 'done' && want.has(`${n.repo}:${n.area}`)).map((n) => n.id));
  return order.filter((id) => open.has(id));
}

export interface SelectionTotals {
  steps: number;
  agentHours: number;
  ownerHours: number;
  /** The latest forecast end (ms) among the selected steps, or null when the forecast schedules none of them. */
  finish: number | null;
}

/**
 * The selection bar's numbers: open steps picked, their agent and owner hours, and the forecast's latest end. A step
 * has one actor, so an owner's step counts its owner hours only (as the counter line does, F-164-T49).
 */
export function selectionTotals(
  nodes: readonly {
    id: string;
    state: string;
    remainingHours: number | null;
    ownerHours: number | null;
    ownerKind?: string | null;
  }[],
  picked: readonly string[],
  items: readonly Pick<ForecastItem, 'id' | 'workEndHigh' | 'wait'>[],
): SelectionTotals {
  const ids = new Set(picked);
  const open = nodes.filter((n) => ids.has(n.id) && n.state !== 'done');
  const round = (h: number) => Math.round(h * 10) / 10;
  const owner = open.filter((n) => isOwnersStep(n));
  const ends = items.filter((i) => ids.has(i.id)).map(landsHigh);
  return {
    steps: open.length,
    agentHours: round(open.filter((n) => !owner.includes(n)).reduce((t, n) => t + (n.remainingHours ?? 0), 0)),
    ownerHours: round(owner.reduce((t, n) => t + (n.ownerHours ?? 0), 0)),
    finish: ends.length ? Math.max(...ends) : null,
  };
}

export type BulkAction = { kind: 'queue'; queue: number } | { kind: 'park' } | { kind: 'unpark' };

/**
 * One bulk action on every picked step, as one positions change. Move to queue N (0-based; past the last makes a new
 * queue): the steps leave their other queue or Parked and go last in that queue, in the order picked; an emptied
 * queue is taken out after. Park takes them out of every queue, Now and their areas' places; Unpark out of Parked.
 */
export function positionsAfterBulk(positions: Positions, picked: readonly string[], action: BulkAction): Positions {
  const ids = new Set(picked);
  const parked = (positions.parked ?? []).filter((r) => !ids.has(r));
  const queues = (positions.queues ?? []).map((q) => q.filter((r) => !ids.has(r)));
  if (action.kind === 'unpark') return { ...positions, queues: positions.queues ?? [], parked };
  if (action.kind === 'queue') {
    if (action.queue < queues.length) queues[action.queue]!.push(...picked);
    else queues.push([...picked]);
    return { ...positions, queues: queues.filter((q) => q.length), parked };
  }
  return {
    now: positions.now.filter((r) => !ids.has(r)),
    areas: Object.fromEntries(Object.entries(positions.areas).map(([a, refs]) => [a, refs.filter((r) => !ids.has(r))])),
    queues: queues.filter((q) => q.length),
    parked: [...parked, ...picked],
  };
}

/** F-164-T13: the selection's bar: its steps, agent and owner hours, and the day it ends, or why no day is said. */
export function selectionText(
  s: ReturnType<typeof selectionTotals>,
  t: Record<'wgPicked' | 'wgHours' | 'wgRecapOwner' | 'wgPickFinish', string>,
  day: (at: number) => string,
  noDate: string,
): string {
  return [
    t.wgPicked.replace('{n}', String(s.steps)),
    ...(s.agentHours ? [`${s.agentHours} ${t.wgHours}`] : []),
    ...(s.ownerHours ? [t.wgRecapOwner.replace('{h}', String(s.ownerHours))] : []),
    ...(s.finish === null ? [] : [noDate || t.wgPickFinish.replace('{d}', day(s.finish))]),
  ].join(' · ');
}
