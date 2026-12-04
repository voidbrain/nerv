/**
 * F-164 (Workshop v2, "one order for every view"): the queue order every Workshop view shows, and the order edits
 * that keep it valid. The coordinator serves no step `rank` yet, so NERV derives it from the solution order it already
 * reads with the design's three rules (docs/decisions/workshop-v2.md, section 0). Pure: no framework, no I/O.
 */

export interface RankInput {
  id: string;
  repo: string;
  parent: string | null;
  state: string;
  dependsOn: string[];
  /** F-035: the node's area's place in the solution area order (coordinator); null or absent when untagged or unordered. */
  areaRank?: number | null;
}

export interface RankedNode {
  id: string;
  /** 1..n in queue order. */
  rank: number;
  /** The order item that places this node (itself, or its record), or null when its record is not in the order. */
  item: string | null;
}

/** The order item a node belongs to: the node itself when listed on its own, else its record when listed. */
export function orderItemOf(
  node: { id: string; parent: string | null; repo?: string },
  items: ReadonlySet<string>,
): string | null {
  if (items.has(node.id)) return node.id;
  const record = recordRef(node);
  if (record && items.has(record)) return record;
  return null;
}

/** B-205: a node's record as the order names it, "repo:F-001"; the live work_graph gives the parent without the repo. */
function recordRef(node: { id: string; parent: string | null; repo?: string }): string | null {
  if (!node.parent) return null;
  if (node.parent.includes(':')) return node.parent;
  const repo = node.repo ?? node.id.slice(0, node.id.indexOf(':'));
  return repo ? `${repo}:${node.parent}` : node.parent;
}

/**
 * Rule 1 (owner 2026-12-03, coordinator:F-035 option B): the order's items first, in their order; then nodes whose
 * record is not in the order, by their area's place in the solution area order (untagged or unordered last), then
 * repository and ID. Rule 2: inside an item, its nodes in dependency order, ties by ID. Rule 3: a node never ranks ahead
 * of an unfinished prerequisite; a later prerequisite is pulled up just ahead of the first node that needs it.
 */
export function rankNodes(nodes: readonly RankInput[], order: readonly string[]): RankedNode[] {
  const items = new Set(order);
  const position = new Map(order.map((ref, i) => [ref, i]));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const itemOf = new Map(nodes.map((n) => [n.id, orderItemOf(n, items)]));
  const base = [...nodes].sort((a, b) => {
    const ia = itemOf.get(a.id) ?? null;
    const ib = itemOf.get(b.id) ?? null;
    if (ia === null && ib !== null) return 1;
    if (ia !== null && ib === null) return -1;
    if (ia === null || ib === null)
      return (
        (a.areaRank ?? Infinity) - (b.areaRank ?? Infinity) || a.repo.localeCompare(b.repo) || a.id.localeCompare(b.id)
      );
    return position.get(ia)! - position.get(ib)! || a.id.localeCompare(b.id);
  });
  const out: string[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();
  const place = (id: string): void => {
    if (placed.has(id) || visiting.has(id)) return;
    visiting.add(id);
    for (const p of [...(byId.get(id)?.dependsOn ?? [])].sort()) {
      const pre = byId.get(p);
      if (pre && pre.state !== 'done') place(p);
    }
    visiting.delete(id);
    placed.add(id);
    out.push(id);
  };
  for (const n of base) place(n.id);
  return out.map((id, i) => ({ id, rank: i + 1, item: itemOf.get(id) ?? null }));
}

/** Prerequisite items per order item: items holding an unfinished prerequisite of any of its nodes. */
export function itemPrerequisites(nodes: readonly RankInput[], order: readonly string[]): Map<string, Set<string>> {
  const items = new Set(order);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const deps = new Map<string, Set<string>>(order.map((ref) => [ref, new Set<string>()]));
  for (const n of nodes) {
    const a = orderItemOf(n, items);
    if (!a) continue;
    for (const p of n.dependsOn) {
      const pre = byId.get(p);
      if (!pre || pre.state === 'done') continue;
      const b = orderItemOf(pre, items);
      if (b && b !== a) deps.get(a)!.add(b);
    }
  }
  return deps;
}

/** The single item a drag moved from `prev` to `next`, or null when the two are not one move apart. */
export function movedItem(prev: readonly string[], next: readonly string[]): string | null {
  if (prev.length !== next.length) return null;
  const k = prev.findIndex((ref, i) => ref !== next[i]);
  if (k < 0) return null;
  for (const candidate of [prev[k]!, next[k]!]) {
    const a = prev.filter((r) => r !== candidate);
    const b = next.filter((r) => r !== candidate);
    if (a.length === b.length && a.every((r, i) => r === b[i])) return candidate;
  }
  return null;
}

export interface ValidMove {
  order: string[];
  /** Items moved to keep the order valid, each with the item that needed it. */
  moved: { ref: string; because: string }[];
}

/**
 * After the owner moved `ref` (from `prev` to `next`), keep every dependency: moved up, its unfinished prerequisite
 * items that now sit after it move just ahead of it; moved down, the items that need it and now sit before it move
 * just after it. Transitive, stable for everything else.
 */
export function keepPrerequisites(
  prev: readonly string[],
  next: readonly string[],
  ref: string,
  deps: ReadonlyMap<string, ReadonlySet<string>>,
): ValidMove {
  const order = [...next];
  const moved: { ref: string; because: string }[] = [];
  const up = next.indexOf(ref) < prev.indexOf(ref);
  const dependents = (b: string) => [...deps.entries()].filter(([, ps]) => ps.has(b)).map(([a]) => a);
  const seen = new Set<string>([ref]);
  const queue = [ref];
  while (queue.length) {
    const cur = queue.shift()!;
    const related = up ? [...(deps.get(cur) ?? [])] : dependents(cur);
    for (const other of related.sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
      const at = order.indexOf(cur);
      const ot = order.indexOf(other);
      if (ot < 0 || seen.has(other)) continue;
      if (up ? ot > at : ot < at) {
        order.splice(ot, 1);
        const target = order.indexOf(cur);
        order.splice(up ? target : target + 1, 0, other);
        moved.push({ ref: other, because: cur });
        seen.add(other);
        queue.push(other);
      }
    }
  }
  return { order, moved };
}

/** A saved, not yet committed order: the full item list, the order base it was made on, and what moved to keep it valid. */
export interface OrderDraft {
  refs: string[];
  base: string;
  moved: { ref: string; because: string }[];
  updated: string;
}

/** A draft whose base the order file no longer has: someone else changed the order since it was made. */
export function draftConflicts(draft: Pick<OrderDraft, 'base'>, currentBase: string): boolean {
  return draft.base !== currentBase;
}

/**
 * Re-applies a conflicting draft onto the current order: the draft's relative order for the items still there, the
 * current order's new items where they now are (they keep their place relative to their current predecessor).
 */
export function reapplyDraft(draftRefs: readonly string[], current: readonly string[]): string[] {
  const now = new Set(current);
  const out = draftRefs.filter((r) => now.has(r));
  const have = new Set(out);
  current.forEach((ref, i) => {
    if (have.has(ref)) return;
    const before = i > 0 ? out.indexOf(current[i - 1]!) : -1;
    out.splice(before + 1, 0, ref);
    have.add(ref);
  });
  return out;
}

export interface UnrankedRecord {
  /** The record (or a lone record node) the owner can rank: `repo:ID`. */
  ref: string;
  /** Its open steps. */
  steps: number;
  /** Their remaining hours (unknown estimates count 0). */
  hours: number;
}

/**
 * B-197: the open work the solution order does not place yet, one entry per record (never one row per step): steps
 * whose record is not an order item, done steps left out, so a record with only done steps is not listed at all.
 */
export function unrankedRecords(
  nodes: readonly (RankInput & { remainingHours?: number | null })[],
  order: readonly string[],
): UnrankedRecord[] {
  const items = new Set(order);
  const byRecord = new Map<string, UnrankedRecord>();
  for (const node of nodes) {
    if (node.state === 'done' || orderItemOf(node, items) !== null) continue;
    const ref = recordRef(node) ?? node.id;
    const entry = byRecord.get(ref) ?? { ref, steps: 0, hours: 0 };
    entry.steps += 1;
    entry.hours += node.remainingHours ?? 0;
    byRecord.set(ref, entry);
  }
  return [...byRecord.values()].sort(
    (a, b) =>
      a.ref.slice(0, a.ref.indexOf(':')).localeCompare(b.ref.slice(0, b.ref.indexOf(':'))) ||
      a.ref.localeCompare(b.ref),
  );
}

/** B-197: refs a draft ranks that the committed order file does not list (the reorder job cannot add them yet). */
export function newlyRanked(draft: readonly string[], committed: readonly string[]): string[] {
  const have = new Set(committed);
  return draft.filter((ref) => !have.has(ref));
}

/**
 * B-209: the queue every view numbers: the coordinator's placement (coordinator:F-035-T06: Now pins, then area by
 * area in the area order, each area by its positions). Null when the coordinator serves no placement (a cache from
 * before F-035-T06), so the old solution order stays in use there. Finished steps come last, so the open steps are
 * numbered without gaps.
 */
export function placedIds(nodes: readonly { id: string; placement: number | null; state: string }[]): string[] | null {
  if (!nodes.some((n) => n.placement !== null)) return null;
  const done = (n: { state: string }) => (n.state === 'done' ? 1 : 0);
  return [...nodes]
    .sort(
      (a, b) => done(a) - done(b) || (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id),
    )
    .map((n) => n.id);
}
