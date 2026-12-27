import type { WorkGraphEdge, WorkGraphNode } from '../../src/live-index.ts';
import { treeRows, type TreeRow } from './work-graph-tree.ts';
import type { PlacedNode, Seen } from './work-graph-layout.ts';

/** F-205-T02 (owner 2026-12-11): how many steps are drawn at a time. */
export const PAGE = 50;

/**
 * F-205-T02: the cards to draw. Every card has its place from the start, so none moves when the next are drawn: in
 * queue order the whole pages that `seen` (what is on screen and a margin) touches, else the cards inside it. `kept`,
 * such as the focused step, is always drawn. `from` and `to` are places in `placed`, 1 first.
 */
export function drawnCards<T extends Pick<PlacedNode, 'x' | 'y' | 'width' | 'height'> & { node: { id: string } }>(
  placed: readonly T[],
  seen: Seen,
  inOrder: boolean,
  kept: readonly string[] = [],
): { cards: T[]; from: number; to: number } {
  const on = (c: T) =>
    c.y < seen.y + seen.height &&
    c.y + c.height > seen.y &&
    (inOrder || (c.x < seen.x + seen.width && c.x + c.width > seen.x));
  const hit = seen.height > 0 ? placed.flatMap((c, i) => (on(c) ? [i] : [])) : [];
  const measured = hit.length > 0;
  if (!inOrder && measured)
    return { cards: placed.filter((c) => on(c) || kept.includes(c.node.id)), from: 1, to: placed.length };
  const start = measured ? Math.floor(hit[0]! / PAGE) * PAGE : 0;
  const end = measured ? Math.ceil((hit.at(-1)! + 1) / PAGE) * PAGE : PAGE;
  const to = Math.min(placed.length, end);
  return {
    cards: placed.filter((c, i) => (i >= start && i < to) || kept.includes(c.node.id)),
    from: to ? start + 1 : 0,
    to,
  };
}

export const areaRef = (n: Pick<WorkGraphNode, 'repo' | 'area'>): string => `${n.repo}:${n.area}`;

/**
 * F-205-T01: the steps with each folded area ("repo:area") as one card at its first step's place; `heads` gives the
 * steps under it, so none is lost. A line into or out of a folded area goes to its card, once.
 */
export function foldAreas(
  steps: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  folded: ReadonlySet<string>,
  title: (ref: string) => string,
): { nodes: readonly WorkGraphNode[]; edges: readonly WorkGraphEdge[]; heads: Map<string, WorkGraphNode[]> } {
  const heads = new Map<string, WorkGraphNode[]>();
  if (!folded.size) return { nodes: steps, edges, heads };
  const headOf = new Map<string, string>();
  const nodes: WorkGraphNode[] = [];
  for (const n of steps) {
    const ref = areaRef(n);
    if (!folded.has(ref)) {
      nodes.push(n);
      continue;
    }
    const id = `area ${ref}`;
    headOf.set(n.id, id);
    if (!heads.has(id)) nodes.push({ ...n, id, title: title(ref) });
    heads.set(id, [...(heads.get(id) ?? []), n]);
  }
  const merged = new Map<string, WorkGraphEdge>();
  for (const e of edges) {
    const from = headOf.get(e.from) ?? e.from;
    const to = headOf.get(e.to) ?? e.to;
    const key = `${from}\n${to}`;
    // A line that is direct for one step is direct for the area.
    if (from !== to && (!merged.has(key) || !e.bridged)) merged.set(key, { ...e, from, to });
  }
  return { nodes, edges: [...merged.values()], heads };
}

/** F-205-T01: the Tree with every group open, for Expand all and to find a step in it. */
export const openTree = (
  nodes: readonly WorkGraphNode[],
  rank: ReadonlyMap<string, number>,
  start: 'project' | 'macro',
): TreeRow<WorkGraphNode>[] => treeRows(nodes, rank, { has: () => true } as unknown as ReadonlySet<string>, start);

/** The groups that hold the step `id`, and its place among the open Tree's rows. */
export function treePath(rows: readonly TreeRow<WorkGraphNode>[], id: string): { keys: string[]; at: number } | null {
  const at = rows.findIndex((r) => r.kind === 'node' && r.node.id === id);
  if (at < 0) return null;
  const keys: string[] = [];
  let depth = rows[at]!.depth;
  for (let i = at; i >= 0 && depth > 0; i--)
    if (rows[i]!.depth < depth) {
      depth = rows[i]!.depth;
      keys.push(rows[i]!.key);
    }
  return { keys, at };
}

/** F-205-T01: how many of `steps` are open and their hours left, in the words of `template`. */
export function stepsLeft(steps: readonly WorkGraphNode[], template: string): string {
  const open = steps.filter((n) => n.state !== 'done');
  const hours = Math.round(open.reduce((h, n) => h + (n.remainingHours ?? 0), 0) * 10) / 10;
  return template.replace('{open}', String(open.length)).replace('{hours}', String(hours));
}

/** F-205-T02: which steps are drawn, or how many, in the words of `template`; a folded area counts all of its own. */
export function pageText(
  template: string,
  page: { cards: readonly unknown[]; from: number; to: number },
  placed: readonly PlacedNode[],
  heads: ReadonlyMap<string, readonly WorkGraphNode[]>,
): string {
  const steps = (end: number) => placed.slice(0, end).reduce((n, p) => n + (heads.get(p.node.id)?.length ?? 1), 0);
  return template
    .replace('{n}', String(page.cards.length))
    .replace('{from}', String(steps(page.from - 1) + 1))
    .replace('{to}', String(steps(page.to)))
    .replace('{total}', String(steps(placed.length)));
}

/** F-205-T02: until 2026-12-27 a browser kept the place of a window of 10 steps; it goes. */
export function forgetWindow(): void {
  try {
    localStorage.removeItem('nerv.workshop.window');
  } catch {
    // storage unavailable: nothing was kept
  }
}

/** Keeps a view choice in this browser; without storage it holds for this visit. */
export function keepLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}
