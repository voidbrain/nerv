/**
 * F-275-T02 (owner 2026-12-27, "ok plan"): what one late step moves. The forecast is run again with the picked step
 * longer; nothing is saved. Plain TypeScript, no I/O.
 */
import { formatDate, type DateLanguage } from './dates.ts';
import { areaForecast, isoDay, landsAt, landsHigh, type Forecast } from './forecast.ts';
import { chainIds, longer, unlisted } from './holds-up.ts';
import type { WorkGraphNode } from './live-index.ts';
import type { WorkshopArea } from './workshop-areas.ts';

/** A step of the picked step's chain with a later day: its new landing, and how many days later. */
export interface LateStep {
  end: number;
  endHigh: number;
  atLeast: boolean;
  days: number;
}
/** An area whose closing day moved: `waits` when a chain step pushes its closing day, else the queues are busier longer. */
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

interface LateCardWords {
  readonly wgAtLeast: string;
  readonly huLateDay: string;
  readonly huLateDays: string;
  readonly huLateNow: string;
}

/** What a card of the chain says when its landing day moves, formatted through src/dates.ts. */
export function lateCardNote(step: LateStep, now: number, language: DateLanguage, words: LateCardWords): string {
  const at = new Date(now);
  const lo = formatDate(isoDay(step.end), language, { now: at }).short;
  const hi = formatDate(isoDay(step.endHigh), language, { now: at }).short;
  const date = (step.atLeast ? `${words.wgAtLeast} ` : '') + (lo === hi ? lo : `${lo} – ${hi}`);
  const days = step.days === 1 ? words.huLateDay : words.huLateDays.replace('{n}', String(step.days));
  return words.huLateNow.replace('{date}', date).replace('{days}', days);
}

/** The slider's bound: twice the step's hours, never under a working day. */
export const lateMax = (hours: number | null): number => Math.max(8, Math.ceil((hours ?? 0) * 2));

const DAY = 86_400_000;
/** Whole calendar days from one local day to another. */
const daysBetween = (from: number, to: number) =>
  Math.round((Date.parse(isoDay(to) + 'T00:00:00Z') - Date.parse(isoDay(from) + 'T00:00:00Z')) / DAY);
const itemArea = (i: { id: string; area: string }) => `${i.id.slice(0, i.id.indexOf(':'))}:${i.area}`;

/**
 * What changes when `id` takes `extra` more hours of work: the steps of its chain and the areas whose day moved, from
 * `run`, the page's own forecast, against `base`, the same forecast as planned. A day moves when the median's or the late
 * one's does. With no extra hours, or when the step has no work left, nothing moves.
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
  if (!Number.isFinite(extra) || extra <= 0) return none;
  const chain = chainIds(nodes, id);
  if (!chain.size) return none;
  const later = run(nodes.map((n) => (n.id === id ? longer(n, extra) : n)));
  const was = new Map(base.items.map((i) => [i.id, i]));
  const steps = new Map<string, LateStep>();
  const chainByArea = new Map<string, (typeof later.items)[number][]>();
  for (const i of later.items) {
    if (!chain.has(i.id)) continue;
    chainByArea.set(itemArea(i), [...(chainByArea.get(itemArea(i)) ?? []), i]);
    const before = was.get(i.id);
    if (!before) continue;
    const [end, endHigh] = [landsAt(i), landsHigh(i)];
    const days = Math.max(daysBetween(landsAt(before), end), daysBetween(landsHigh(before), endHigh));
    if (days > 0) steps.set(i.id, { end, endHigh, atLeast: i.atLeast, days });
  }
  // An area the list does not name goes by its id, whether it waits for the step or for its turn.
  const known = new Set(areas.map((a) => a.ref));
  const allRefs = new Set(later.items.map(itemArea));
  const every = [...areas, ...[...allRefs].filter((ref) => !known.has(ref)).map(unlisted)];
  const after = new Map(areaForecast(every, later).map((a) => [a.ref, a]));
  const moved = areaForecast(every, base).flatMap((b) => {
    const a = after.get(b.ref);
    if (!a || a.end === null || a.endHigh === null || b.end === null || b.endHigh === null) return [];
    const days = Math.max(daysBetween(b.end, a.end), daysBetween(b.endHigh, a.endHigh));
    if (days <= 0) return [];
    const waits = (chainByArea.get(b.ref) ?? []).some(
      (i) => daysBetween(b.end!, landsAt(i)) > 0 || daysBetween(b.endHigh!, landsHigh(i)) > 0,
    );
    const { ref, title, end, endHigh, atLeast } = a;
    return [{ ref, title, end, endHigh, atLeast, days, waits }];
  });
  return { step: id, extra, steps, areas: moved.sort((a, b) => a.endHigh - b.endHigh || a.ref.localeCompare(b.ref)) };
}
