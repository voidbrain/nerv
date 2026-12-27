/**
 * F-275-T01 (owner 2026-12-27, "ok plan"): what a picked step holds up: the open steps that wait for it, the areas that
 * cannot close without it with the Summary's date, and how much longer it can take before that date moves. Plain
 * TypeScript, no I/O.
 */
import { areaForecast, isoDay, stepHours, type Forecast } from './forecast.ts';
import type { WorkGraphNode } from './live-index.ts';
import type { WorkshopArea } from './workshop-areas.ts';

/** The room is looked for up to this many hours; past it the answer is "at least". */
export const ROOM_LIMIT_HOURS = 40;

export interface HeldArea {
  /** "repo:area". */
  ref: string;
  title: string;
  /** When its last open step lands, as the Summary has it: median and 80th percentile. */
  end: number;
  endHigh: number;
  atLeast: boolean;
  /** Its open steps that do not wait for the picked one: with any left, the area does not close with this step. */
  rest: number;
}
export interface HoldsUp {
  /** The open steps that wait for it, at any depth. */
  waiting: number;
  /** The areas with one of them open, or that this step alone keeps open; the first to close first. */
  areas: HeldArea[];
}
/** How many hours longer the step can take before an area's day moves; `limit`: at least that many. */
export interface Room {
  hours: number;
  limit: boolean;
}

/** Work left, as the forecast counts it. */
const isOpen = (n: WorkGraphNode) => n.kind === 'step' && n.state !== 'done' && n.status !== 'implemented';
const areaRef = (n: WorkGraphNode) => `${n.repo}:${n.area}`;

/** What the step `id` holds up in the forecast `f` of these nodes; null when it has no work left or is not there. */
export function holdsUp(
  nodes: readonly WorkGraphNode[],
  areas: readonly WorkshopArea[],
  f: Forecast,
  id: string,
): HoldsUp | null {
  const open = nodes.filter(isOpen);
  const picked = open.find((n) => n.id === id);
  if (!picked) return null;
  const next = new Map<string, WorkGraphNode[]>();
  for (const n of open) for (const d of n.dependsOn) next.set(d, [...(next.get(d) ?? []), n]);
  const waiting = new Set<WorkGraphNode>();
  const queue = [picked];
  for (let n = queue.pop(); n; n = queue.pop())
    for (const w of next.get(n.id) ?? [])
      if (w !== picked && !waiting.has(w)) {
        waiting.add(w);
        queue.push(w);
      }
  const held = new Set([...waiting].map(areaRef));
  const own = areaRef(picked);
  if (open.every((n) => n === picked || areaRef(n) !== own)) held.add(own);
  const known = new Map(areas.map((a) => [a.ref, a]));
  const listed = [...held].map((ref) => known.get(ref) ?? unlisted(ref));
  return {
    waiting: waiting.size,
    areas: areaForecast(listed, f)
      .flatMap(({ ref, title, end, endHigh, atLeast }) => {
        if (end === null || endHigh === null) return [];
        const rest = open.filter((n) => areaRef(n) === ref && n !== picked && !waiting.has(n)).length;
        return [{ ref, title, end, endHigh, atLeast, rest }];
      })
      .sort((a, b) => a.endHigh - b.endHigh || a.ref.localeCompare(b.ref)),
  };
}

/** An area the areas list does not name goes by its id. */
function unlisted(ref: string): WorkshopArea {
  const [repo, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  return { rank: 0, ref, repo, id, title: id, known: false, done: 0, implemented: 0, open: 0, hoursLeft: 0 };
}

/**
 * The room of each area in `refs`: `run`, the page's own forecast, is asked again with the step an hour longer each time,
 * until each area ends on a later day or the limit is reached. Every hour is tried: the queues share the work, so one
 * more hour can move a date that two more do not. A generator, so a page can rest between two forecasts.
 */
export function* lateRoom(
  nodes: readonly WorkGraphNode[],
  run: (nodes: readonly WorkGraphNode[]) => Forecast,
  id: string,
  refs: readonly string[],
): Generator<void, Map<string, Room>> {
  const days = (f: Forecast) =>
    new Map(areaForecast(refs.map(unlisted), f).map((a) => [a.ref, [isoDay(a.end ?? 0), isoDay(a.endHigh ?? 0)]]));
  const base = days(run(nodes));
  const out = new Map<string, Room>();
  for (let more = 1; more <= ROOM_LIMIT_HOURS && out.size < refs.length; more++) {
    yield;
    const now = days(run(nodes.map((n) => (n.id === id ? longer(n, more) : n))));
    for (const ref of refs)
      if (!out.has(ref) && now.get(ref)!.some((day, i) => day > base.get(ref)![i]!))
        out.set(ref, { hours: more - 1, limit: false });
  }
  for (const ref of refs) if (!out.has(ref)) out.set(ref, { hours: ROOM_LIMIT_HOURS, limit: true });
  return out;
}

/** The step with `more` hours of work on top of what is left. */
function longer(n: WorkGraphNode, more: number): WorkGraphNode {
  const hours = (stepHours(n) ?? 0) + more;
  return { ...n, remainingHours: hours, ...(n.ownerHours === null ? {} : { ownerHours: hours }) };
}
