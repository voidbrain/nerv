/**
 * F-164-T26: the Workshop's drag to reorder, pure parts shared by the service and the card. The coordinator keeps the
 * Now pins and each area's positions in docs/solution-positions.json (coordinator:F-035-T06) and the area order in
 * docs/solution-areas.json (coordinator:F-035-T08); its reorder job validates and rewrites both, never writing git.
 * The card drags one lane: the Now pins, a divider, then the picked area's open steps. Owner 2026-12-03, option B:
 * a pin keeps its home position, so leaving Now returns a step to its old place.
 */

import type { LiveIndexGraphView } from './live-index.ts';
import { queueName } from './queue-runs.ts';

export interface Positions {
  now: string[];
  /** "repo:area" -> refs in their place inside the area. */
  areas: Record<string, string[]>;
  /** F-185-T02 (coordinator:F-040-T03): each queue's refs; a ref is in one queue or parked, never both. */
  queues?: string[][];
  parked?: string[];
}

/** What a commit sends: the whole positions file and/or the whole area order, each with the base it was loaded at. */
export interface PositionsRequest {
  positions?: Positions;
  positionsBase?: string;
  areaOrder?: string[];
  areasBase?: string;
}

export type PositionsView =
  | { state: 'ready'; positions: Positions; positionsBase: string; areaOrder: string[]; areasBase: string }
  | { state: 'failed'; reason: string };

export type PositionsProposal = { ok: true; title: string } | { ok: false; message: string; stale: boolean };

/** The lane item that separates the Now pins from the picked area's steps. */
export const NOW_DIVIDER = 'now:divider';

const REF = /^[a-z][a-z0-9-]*:[BF]-\d{3}(?:-T\d{2})?$/;
const AREA = /^[a-z][a-z0-9-]*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX = 500;

/** The coordinator job's stale refusals (its src/positions.mjs and src/areas.mjs contracts); the card reloads on them. */
const STALE = [
  'the positions changed since the card loaded it; reload them and try again',
  'the area order changed since the card loaded it; reload it and try again',
];
export function isStalePositionsMessage(message: string): boolean {
  return STALE.includes(message);
}

function list(value: unknown, shape: RegExp, what: string): string[] {
  if (!Array.isArray(value) || value.length > MAX || value.some((r) => typeof r !== 'string' || !shape.test(r)))
    throw new Error(`${what} must be a list of ${shape === AREA ? '<repo>:<area>' : '<repo>:<ID>'}.`);
  if (new Set(value).size !== value.length) throw new Error(`${what} names an item twice.`);
  return [...(value as string[])];
}

/** A list of `<repo>:<ID>`, each once. */
export function refList(value: unknown, what: string): string[] {
  return list(value, REF, what);
}

export function positionsOf(value: unknown): Positions {
  const v = value as Record<string, unknown> | null;
  const keys = ['now', 'areas', 'queues', 'parked'];
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k)))
    throw new Error('Positions take now, areas, queues and parked.');
  const areas = v.areas as Record<string, unknown> | null;
  if (!areas || typeof areas !== 'object' || Array.isArray(areas)) throw new Error('Positions take now and areas.');
  const out: Positions = { now: list(v.now, REF, 'now'), areas: {} };
  for (const [area, refs] of Object.entries(areas)) {
    if (!AREA.test(area)) throw new Error('An area key must be <repo>:<area>.');
    out.areas[area] = list(refs, REF, area);
  }
  if (v.queues !== undefined) {
    if (!Array.isArray(v.queues) || v.queues.length > MAX) throw new Error('queues must be a list of lists.');
    out.queues = v.queues.map((q, i) => list(q, REF, queueName(i + 1)));
  }
  if (v.parked !== undefined) out.parked = list(v.parked, REF, 'parked');
  list([...(out.queues ?? []).flat(), ...(out.parked ?? [])], REF, 'queues and parked');
  return out;
}

function base(value: unknown, what: string): string {
  if (typeof value !== 'string' || !HASH.test(value))
    throw new Error(`${what} must be the 64-hex base it was loaded at.`);
  return value;
}

/** A commit or draft body checked: at least one part, each with its base. */
export function parsePositionsRequest(value: unknown): PositionsRequest {
  const v = value as Record<string, unknown> | null;
  const keys = ['positions', 'positionsBase', 'areaOrder', 'areasBase'];
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k)))
    throw new Error('A positions change takes positions, positionsBase, areaOrder and areasBase.');
  const out: PositionsRequest = {};
  if (v.positions !== undefined || v.positionsBase !== undefined) {
    out.positions = positionsOf(v.positions);
    out.positionsBase = base(v.positionsBase, 'positionsBase');
  }
  if (v.areaOrder !== undefined || v.areasBase !== undefined) {
    out.areaOrder = list(v.areaOrder, AREA, 'areaOrder');
    out.areasBase = base(v.areasBase, 'areasBase');
  }
  if (!out.positions && !out.areaOrder) throw new Error('A positions change needs positions or an area order.');
  return out;
}

/** The job's `show-positions` and `show-areas` answers, read in their contract shape. */
export function readShowAnswers(positions: unknown, areas: unknown): Extract<PositionsView, { state: 'ready' }> {
  const p = positions as Record<string, unknown> | null;
  const a = areas as Record<string, unknown> | null;
  for (const answer of [p, a])
    if (answer?.ok === false && typeof answer.message === 'string') throw new Error(answer.message.slice(0, 300));
  if (!p || p.ok !== true || !a || a.ok !== true || !Array.isArray(a.items))
    throw new Error('the reorder job sent no positions or area order');
  return {
    state: 'ready',
    positions: positionsOf({ now: p.now, areas: p.areas, queues: p.queues, parked: p.parked }),
    positionsBase: base(p.base, 'the positions base'),
    areaOrder: list(
      a.items.map((i) => (i as { ref?: unknown })?.ref),
      AREA,
      'the area order',
    ),
    areasBase: base(a.base, 'the area order base'),
  };
}

/** A `propose-positions` or `propose-areas` answer: the rewrite and its title (null: nothing moved), or the refusal. */
export function readProposeAnswer(
  value: unknown,
): { ok: true; content: string; title: string | null } | { ok: false; message: string } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') throw new Error('the reorder job sent no proposal');
  if (a.ok === false && typeof a.message === 'string' && a.message)
    return { ok: false, message: a.message.slice(0, 300) };
  if (a.ok !== true || typeof a.content !== 'string' || (a.title !== null && typeof a.title !== 'string'))
    throw new Error('the reorder job sent a malformed proposal');
  return { ok: true, content: a.content, title: a.title as string | null };
}

interface LaneNode {
  id: string;
  repo: string;
  area: string;
  state: string;
}

/** The lane the card drags: the Now pins, the divider, then the area's open unpinned steps (positioned, then by ID). */
export function laneOf(positions: Positions, nodes: readonly LaneNode[], areaRef: string): string[] {
  const placed = positions.areas[areaRef] ?? [];
  const at = (id: string) => {
    const i = placed.indexOf(id);
    return i === -1 ? Infinity : i;
  };
  const area = areaRef
    ? nodes
        .filter((n) => `${n.repo}:${n.area}` === areaRef && n.state !== 'done' && !positions.now.includes(n.id))
        .map((n) => n.id)
        .sort((x, y) => at(x) - at(y) || (x < y ? -1 : x > y ? 1 : 0))
    : [];
  return [...positions.now, NOW_DIVIDER, ...area];
}

/**
 * The positions after the owner drags the lane: above the divider is Now, in order; below are the area's steps in
 * their new places. A step pinned in Now keeps its old place in its area, so unpinning it returns it there.
 */
export function positionsAfterLane(positions: Positions, areaRef: string, lane: readonly string[]): Positions {
  const cut = lane.indexOf(NOW_DIVIDER);
  const now = lane.slice(0, cut);
  const below = lane.slice(cut + 1);
  const areas = { ...positions.areas };
  if (areaRef) {
    const old = positions.areas[areaRef] ?? [];
    // A step pinned from another area and dropped here leaves Now; it keeps its own area (retagging is F-164-T27).
    const next = below.filter((r) => old.includes(r) || !positions.now.includes(r));
    old.forEach((ref, i) => {
      if (now.includes(ref) && !next.includes(ref)) next.splice(Math.min(i, next.length), 0, ref);
    });
    areas[areaRef] = next;
  }
  return { ...positions, now, areas };
}

/**
 * F-164-T41: a card's Move earlier (-1) or Move later (+1): one place inside Now when the step is pinned, else inside
 * its area's open steps (as the lane orders them). Null when it cannot move: at either end, done or unknown.
 */
export function positionsAfterMove(
  positions: Positions,
  nodes: readonly LaneNode[],
  id: string,
  by: -1 | 1,
): Positions | null {
  const swap = (list: readonly string[]): string[] | null => {
    const i = list.indexOf(id);
    const j = i + by;
    if (i === -1 || j < 0 || j >= list.length) return null;
    const out = [...list];
    [out[i], out[j]] = [out[j]!, out[i]!];
    return out;
  };
  if (positions.now.includes(id)) {
    const now = swap(positions.now);
    return now && { ...positions, now };
  }
  const n = nodes.find((x) => x.id === id);
  if (!n || n.state === 'done') return null;
  const ref = `${n.repo}:${n.area}`;
  const area = swap(laneOf(positions, nodes, ref).slice(positions.now.length + 1));
  return area && { ...positions, areas: { ...positions.areas, [ref]: area } };
}

/** F-164-T41: Pin to Now adds the step at the end of Now; Unpin takes it out. Its place in its area is kept. */
export function positionsAfterPin(positions: Positions, id: string, pin: boolean): Positions {
  if (pin === positions.now.includes(id)) return positions;
  return { ...positions, now: pin ? [...positions.now, id] : positions.now.filter((r) => r !== id) };
}

/** F-185-T02: the queues without `id`, an emptied queue taken out. */
function queuesWithout(positions: Positions, id: string): string[][] {
  return (positions.queues ?? []).map((q) => q.filter((r) => r !== id)).filter((q) => q.length);
}

/**
 * F-185-T02: Add to new queue (`queue` past the last) or Move to queue N (0-based): the step leaves its other queue or
 * Parked and goes last in that queue. Queues are numbered after an emptied one is taken out.
 */
export function positionsAfterQueue(positions: Positions, id: string, queue: number): Positions {
  const queues = (positions.queues ?? []).map((q) => q.filter((r) => r !== id));
  if (queue < queues.length) queues[queue]!.push(id);
  else queues.push([id]);
  return {
    ...positions,
    queues: queues.filter((q) => q.length),
    parked: (positions.parked ?? []).filter((r) => r !== id),
  };
}

/**
 * F-185-T02: Park takes the step out of every queue, Now and its area's places, so nothing ranks or runs it; Unpark
 * takes it out of Parked, and it comes back not ranked.
 */
export function positionsAfterPark(positions: Positions, id: string, park: boolean): Positions {
  const parked = (positions.parked ?? []).filter((r) => r !== id);
  if (!park) return { ...positions, queues: positions.queues ?? [], parked };
  const areas = Object.fromEntries(
    Object.entries(positions.areas).map(([a, refs]) => [a, refs.filter((r) => r !== id)]),
  );
  return {
    now: positions.now.filter((r) => r !== id),
    areas,
    queues: queuesWithout(positions, id),
    parked: [...parked, id],
  };
}

/**
 * B-630: the positions as every view shows them and every save writes them: without the pins whose work is closed (a
 * whole record's once none of its steps is open). The base stays the file's. The index drops a step some days after it
 * closed, so a step it does not send is closed when its record was read; what was not read keeps its pin.
 */
export function withOpenPins(view: PositionsView, index: LiveIndexGraphView): PositionsView {
  if (view.state !== 'ready' || index.state !== 'ready') return view;
  const unread = new Set(index.unknown.map((u) => u.repo));
  const stepsOf = new Map(index.graph.records.filter((r) => !unread.has(r.repo)).map((r) => [r.id, r.steps]));
  const open = new Set(
    index.graph.nodes.filter((n) => n.state !== 'done').flatMap((n) => [n.id, `${n.repo}:${n.parent}`]),
  );
  const closed = (ref: string) => !open.has(ref) && !!stepsOf.get(ref.replace(/-T\d{2}$/, ''));
  return { ...view, positions: { ...view.positions, now: view.positions.now.filter((r) => !closed(r)) } };
}

/**
 * F-164-T41: the views' numbers follow a positions draft at once, before the coordinator places it: the open Now pins
 * first, in their order; then each area's other steps take the places its steps hold in the order, in the draft's
 * order for that area (a local approximation of the coordinator's placement until the PR merges). F-170-T32: with a
 * draft area order, the other steps go area by area in that order first (as the coordinator places them); an area it
 * does not name keeps its place after the named ones.
 */
export function orderAfterPositions(
  order: readonly string[],
  nodes: readonly LaneNode[],
  positions: Positions,
  areaOrder?: readonly string[],
): string[] {
  const open = new Set(nodes.filter((n) => n.state !== 'done').map((n) => n.id));
  const now = positions.now.filter((id) => open.has(id) && order.includes(id));
  const areaOf = new Map(nodes.map((n) => [n.id, `${n.repo}:${n.area}`]));
  const rest = order.filter((id) => !now.includes(id));
  if (areaOrder) {
    const at = (id: string) => {
      const i = areaOrder.indexOf(areaOf.get(id) ?? '');
      return i === -1 ? areaOrder.length : i;
    };
    rest.sort((x, y) => at(x) - at(y));
  }
  const out = [...rest];
  for (const ref of new Set(rest.filter((id) => open.has(id)).map((id) => areaOf.get(id)!))) {
    const slots = rest.flatMap((id, i) => (open.has(id) && areaOf.get(id) === ref ? [i] : []));
    const placed = laneOf(positions, nodes, ref)
      .slice(positions.now.length + 1)
      .filter((id) => rest.includes(id));
    slots.forEach((slot, k) => (out[slot] = placed[k]!));
  }
  return [...now, ...out];
}

/**
 * F-164-T04: "Prioritise these": the picked steps go first in Now, in the order picked, each after its unfinished
 * prerequisites (depth first, so a step never comes before one it depends on); a done or unknown step is skipped and
 * the other pins follow. `added` names the prerequisites pulled in that were not picked. Places in areas are kept.
 */
export function positionsAfterPrioritise(
  positions: Positions,
  nodes: readonly (LaneNode & { dependsOn: readonly string[] })[],
  picked: readonly string[],
): { positions: Positions; added: string[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    const n = byId.get(id);
    if (!n || n.state === 'done' || seen.has(id) || positions.parked?.includes(id)) return;
    seen.add(id);
    for (const p of n.dependsOn) visit(p);
    out.push(id);
  };
  for (const id of picked) visit(id);
  if (!out.length) return { positions, added: [] };
  return {
    positions: { ...positions, now: [...out, ...positions.now.filter((id) => !out.includes(id))] },
    added: out.filter((id) => !picked.includes(id)),
  };
}

/** F-197-T02: the record a step belongs to, as the Tree groups it (a record with no steps stands under its own ID). */
export function recordOf(n: { id: string; parent: string | null }): string {
  return n.parent ?? n.id.slice(n.id.indexOf(':') + 1);
}

/**
 * F-197-T02: a Tree record row's Move earlier (-1) or later (+1): the record's open unpinned steps move as one block
 * past the next record's block inside their area (each block keeps its steps in order). Null when it cannot move: at
 * either end, or with no open step in the area's lane.
 */
export function positionsAfterRecordMove(
  positions: Positions,
  nodes: readonly (LaneNode & { parent: string | null })[],
  areaRef: string,
  record: string,
  by: -1 | 1,
): Positions | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const blocks = new Map<string, string[]>();
  for (const id of laneOf(positions, nodes, areaRef).slice(positions.now.length + 1)) {
    const r = recordOf(byId.get(id)!);
    blocks.set(r, [...(blocks.get(r) ?? []), id]);
  }
  const keys = [...blocks.keys()];
  const i = keys.indexOf(record);
  const j = i + by;
  if (i === -1 || j < 0 || j >= keys.length) return null;
  [keys[i], keys[j]] = [keys[j]!, keys[i]!];
  return { ...positions, areas: { ...positions.areas, [areaRef]: keys.flatMap((k) => blocks.get(k)!) } };
}

/**
 * F-197-T02: a Tree area row's Move earlier (-1) or later (+1) past `neighbour`, the area beside it in the Tree: the
 * solution's area order with `ref` put just before (or after) it. An area the order does not list is added (the order
 * draws unlisted areas last, by name).
 */
export function areaOrderAfterMove(areaOrder: readonly string[], ref: string, neighbour: string, by: -1 | 1): string[] {
  const out = areaOrder.filter((r) => r !== ref);
  if (!out.includes(neighbour)) out.push(neighbour);
  out.splice(out.indexOf(neighbour) + (by === 1 ? 1 : 0), 0, ref);
  return out;
}

/**
 * F-197-T02: the views' numbers follow an area order draft at once, before the coordinator places it: the Now pins
 * stay first; the other steps keep their order inside an area, area by area in the draft's area order (areas it does
 * not list after, in their order). A local approximation until the PR merges, as orderAfterPositions is.
 */
export function orderAfterAreaOrder(
  order: readonly string[],
  nodes: readonly LaneNode[],
  positions: Positions,
  areaOrder: readonly string[],
): string[] {
  const areaOf = new Map(nodes.map((n) => [n.id, `${n.repo}:${n.area}`]));
  const now = order.filter((id) => positions.now.includes(id));
  const rest = order.filter((id) => !positions.now.includes(id));
  const at = (id: string) => {
    const i = areaOrder.indexOf(areaOf.get(id) ?? '');
    return i === -1 ? Infinity : i;
  };
  const first = new Map<string, number>();
  rest.forEach((id, i) => first.has(areaOf.get(id) ?? '') || first.set(areaOf.get(id) ?? '', i));
  const sorted = rest
    .map((id, i) => ({ id, i }))
    .sort(
      (a, b) =>
        at(a.id) - at(b.id) || first.get(areaOf.get(a.id) ?? '')! - first.get(areaOf.get(b.id) ?? '')! || a.i - b.i,
    );
  return [...now, ...sorted.map((x) => x.id)];
}

/**
 * F-197-T02: a Tree row dropped on another of its kind takes that row's place, as repeated Move earlier / later would:
 * a record among its area's records, a step among its area's open steps (or among the Now pins). Null when the two
 * are not in the same list or are the same row.
 */
export function positionsAfterDrop(
  positions: Positions,
  nodes: readonly (LaneNode & { parent: string | null })[],
  drop:
    { kind: 'record'; areaRef: string; record: string; target: string } | { kind: 'step'; id: string; target: string },
): Positions | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let list: string[];
  let s: number;
  let t: number;
  if (drop.kind === 'record') {
    const lane = laneOf(positions, nodes, drop.areaRef).slice(positions.now.length + 1);
    list = [...new Set(lane.map((id) => recordOf(byId.get(id)!)))];
    [s, t] = [list.indexOf(drop.record), list.indexOf(drop.target)];
  } else {
    const n = byId.get(drop.id);
    if (!n) return null;
    list = positions.now.includes(drop.id)
      ? positions.now
      : laneOf(positions, nodes, `${n.repo}:${n.area}`).slice(positions.now.length + 1);
    [s, t] = [list.indexOf(drop.id), list.indexOf(drop.target)];
  }
  if (s === -1 || t === -1 || s === t) return null;
  const by = t < s ? -1 : 1;
  let p: Positions | null = positions;
  for (let k = 0; k < Math.abs(t - s) && p; k++)
    p =
      drop.kind === 'record'
        ? positionsAfterRecordMove(p, nodes, drop.areaRef, drop.record, by)
        : positionsAfterMove(p, nodes, drop.id, by);
  return p;
}
