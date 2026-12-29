/**
 * F-275-T02 (owner 2026-12-27, "ok plan"): what one late step moves. The forecast is run again with the picked step
 * longer; nothing is saved. Plain TypeScript, no I/O.
 */
import { areaForecast, isoDay, type Forecast } from './forecast.ts';
import { chainIds, longer, unlisted } from './holds-up.ts';
import type { WorkGraphNode } from './live-index.ts';
import type { WorkshopArea } from './workshop-areas.ts';

/** A step of the picked step's chain with a later day: its new landing, and how many days later. */
export interface LateStep {
  end: number;
  endHigh: number;
  days: number;
}
/** An area whose closing day moved: `waits` when it holds a step of the chain, else the queues are busier longer. */
export interface LateArea {
  ref: string;
  title: string;
  end: number;
  endHigh: number;
  atLeast: boolean;
  days: number;
  waits: boolean;
}
export interface Late {
  step: string;
  /** Hours of work on top of the estimate. */
  extra: number;
  steps: ReadonlyMap<string, LateStep>;
  areas: LateArea[];
}

/** The slider's bound: twice the step's hours, never under a working day. */
export const lateMax = (hours: number | null): number => Math.max(8, Math.ceil((hours ?? 0) * 2));

const DAY = 86_400_000;
/** Whole calendar days from one local day to another. */
const daysBetween = (from: number, to: number) =>
  Math.round((Date.parse(isoDay(to) + 'T00:00:00Z') - Date.parse(isoDay(from) + 'T00:00:00Z')) / DAY);

/**
 * What changes when `id` takes `extra` more hours of work: the steps of its chain and the areas whose day moved, from
 * `run`, the page's own forecast, against `base`, the same forecast as planned. A day moves when the median's or the late
 * one's does. With no extra hours nothing moves.
 */
export function lateStep(
  nodes: readonly WorkGraphNode[],
  areas: readonly WorkshopArea[],
  base: Forecast,
  run: (nodes: readonly WorkGraphNode[]) => Forecast,
  id: string,
  extra: number,
): Late {
  const none: Late = { step: id, extra, steps: new Map(), areas: [] };
  const chain = chainIds(nodes, id);
  if (extra <= 0 || !chain.size) return none;
  const later = run(nodes.map((n) => (n.id === id ? longer(n, extra) : n)));
  const was = new Map(base.items.map((i) => [i.id, i]));
  const steps = new Map<string, LateStep>();
  for (const i of later.items) {
    const before = was.get(i.id);
    if (!chain.has(i.id) || !before) continue;
    const days = Math.max(daysBetween(before.end, i.end), daysBetween(before.endHigh, i.endHigh));
    if (days > 0) steps.set(i.id, { end: i.end, endHigh: i.endHigh, days });
  }
  const waiting = new Set(nodes.filter((n) => chain.has(n.id)).map((n) => `${n.repo}:${n.area}`));
  // An area the list does not name goes by its id, as in the sentence of what the step holds up.
  const known = new Set(areas.map((a) => a.ref));
  const every = [...areas, ...[...waiting].filter((ref) => !known.has(ref)).map(unlisted)];
  const after = new Map(areaForecast(every, later).map((a) => [a.ref, a]));
  const moved = areaForecast(every, base).flatMap((b) => {
    const a = after.get(b.ref);
    if (!a || a.end === null || a.endHigh === null || b.end === null || b.endHigh === null) return [];
    const days = Math.max(daysBetween(b.end, a.end), daysBetween(b.endHigh, a.endHigh));
    if (days <= 0) return [];
    const { ref, title, end, endHigh, atLeast } = a;
    return [{ ref, title, end, endHigh, atLeast, days, waits: waiting.has(ref) }];
  });
  return { step: id, extra, steps, areas: moved.sort((a, b) => a.endHigh - b.endHigh || a.ref.localeCompare(b.ref)) };
}
