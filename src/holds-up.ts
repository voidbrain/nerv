/**
 * F-275-T01 (owner 2026-12-27, "ok plan"): what a picked step holds up: the open steps that wait for it, the areas that
 * cannot close without it with the Summary's date, and how much more work it can take before that date moves. Plain
 * TypeScript, no I/O.
 */
import { areaForecast, isoDay, stepHours, type Forecast } from './forecast.ts';
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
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
/**
 * How many hours of work the step can take on top of its estimate before an area's day moves; `limit`: at least that
 * many. `missing`: a step without an estimate counts as no work in that day, so no number holds until it has one.
 */
export type Room = { hours: number; limit: boolean } | { missing: string };

/** Work left, as the forecast counts it. */
const isOpen = (n: WorkGraphNode) => n.kind === 'step' && n.state !== 'done' && n.status !== 'implemented';
const areaRef = (n: WorkGraphNode) => `${n.repo}:${n.area}`;

/** The steps that `next` leads to from these, at any depth; one of these only when a cycle leads back to it. */
function reached(from: readonly WorkGraphNode[], next: (n: WorkGraphNode) => readonly WorkGraphNode[]) {
  const out = new Set<WorkGraphNode>();
  const queue = [...from];
  for (let n = queue.pop(); n; n = queue.pop())
    for (const w of next(n))
      if (!out.has(w)) {
        out.add(w);
        queue.push(w);
      }
  return out;
}
/** The open steps that wait for `picked`, at any depth, without itself. */
function waitingFor(open: readonly WorkGraphNode[], picked: WorkGraphNode): Set<WorkGraphNode> {
  const next = new Map<string, WorkGraphNode[]>();
  for (const n of open) for (const d of n.dependsOn) next.set(d, [...(next.get(d) ?? []), n]);
  const waiting = reached([picked], (n) => next.get(n.id) ?? []);
  waiting.delete(picked);
  return waiting;
}

/** F-275-T02: the picked step and every open step that waits for it, at any depth; empty when it has no work left. */
export function chainIds(nodes: readonly WorkGraphNode[], id: string): Set<string> {
  const open = nodes.filter(isOpen);
  const picked = open.find((n) => n.id === id);
  if (!picked) return new Set();
  return new Set([id, ...[...waitingFor(open, picked)].map((n) => n.id)]);
}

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
  const waiting = waitingFor(open, picked);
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
export function unlisted(ref: string): WorkshopArea {
  const [repo, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
  return { rank: 0, ref, repo, id, title: id, known: false, done: 0, implemented: 0, open: 0, hoursLeft: 0 };
}

/**
 * The step whose missing estimate leaves the area's end open, or null: one between the picked step and that end first,
 * then one before the end, then any other the queues run first; the first to start among them. The forecast says when
 * there is one ("at least").
 */
function missingEstimate(nodes: readonly WorkGraphNode[], f: Forecast, id: string, ref: string): string | null {
  const open = nodes.filter(isOpen);
  const inArea = open.filter((n) => areaRef(n) === ref);
  const items = new Map(f.items.map((i) => [i.id, i]));
  if (!inArea.some((n) => items.get(n.id)?.atLeast)) return null;
  const picked = open.find((n) => n.id === id)!;
  const byId = new Map(open.map((n) => [n.id, n]));
  const before = reached(inArea, (n) => n.dependsOn.flatMap((d) => byId.get(d) ?? []));
  for (const n of inArea) before.add(n);
  const waiting = waitingFor(open, picked).add(picked);
  const far = (n: WorkGraphNode) => (!before.has(n) ? 2 : waiting.has(n) ? 0 : 1);
  const start = (n: WorkGraphNode) => items.get(n.id)?.start ?? Infinity;
  const [found] = open
    .filter((n) => stepHours(n) === null || n.estimateMissing)
    .sort((a, b) => far(a) - far(b) || start(a) - start(b) || a.id.localeCompare(b.id));
  return found?.id ?? null;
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
  const asPlanned = run(nodes);
  const base = days(asPlanned);
  const out = new Map<string, Room>();
  for (const ref of refs) {
    const missing = missingEstimate(nodes, asPlanned, id, ref);
    if (missing) out.set(ref, { missing });
  }
  for (let more = 1; more <= ROOM_LIMIT_HOURS && out.size < refs.length; more++) {
    yield;
    const later = run(nodes.map((n) => (n.id === id ? longer(n, more) : n)));
    const now = days(later);
    for (const ref of refs) {
      if (out.has(ref)) continue;
      // B-636: the longer step can bring the area's date to hang on a missing estimate that it did not hang on before.
      const moved = now.get(ref)!.some((day, i) => day > base.get(ref)![i]!);
      const missing = moved ? null : missingEstimate(nodes, later, id, ref);
      if (moved) out.set(ref, { hours: more - 1, limit: false });
      else if (missing) out.set(ref, { missing });
    }
  }
  for (const ref of refs) if (!out.has(ref)) out.set(ref, { hours: ROOM_LIMIT_HOURS, limit: true });
  return out;
}

/** The step with `more` hours of work on top of what is left, in its own lane. */
export function longer(n: WorkGraphNode, more: number): WorkGraphNode {
  const base = stepHours(n);
  const hours = (base ?? 0) + more;
  const estimateMissing = n.estimateMissing || base === null;
  return isOwnersStep(n)
    ? { ...n, ownerHours: hours, remainingHours: hours, estimateMissing }
    : { ...n, remainingHours: hours, estimateMissing };
}
