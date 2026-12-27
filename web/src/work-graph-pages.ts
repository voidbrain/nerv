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

/** The steps drawn: how many (`n`) of the `total` that are not in a folded group, and, in order, from which to which. */
export interface DrawnSteps {
  from?: number;
  to?: number;
  n: number;
  total: number;
}

/** F-205-T02: the steps among the drawn cards; a folded area's card (`heads`) is no step. */
export function drawnSteps(
  page: { cards: readonly PlacedNode[]; from: number; to: number },
  placed: readonly PlacedNode[],
  heads: ReadonlyMap<string, unknown>,
): Required<DrawnSteps> {
  const steps = (cards: readonly PlacedNode[]) => cards.filter((p) => !heads.has(p.node.id)).length;
  const from = steps(placed.slice(0, Math.max(0, page.from - 1))) + 1;
  return { from, to: steps(placed.slice(0, page.to)), n: steps(page.cards), total: steps(placed) };
}

/** F-205-T02: the line above a view: which steps are drawn, and how many of `all` are in folded groups. */
export function windowLine(
  words: { range: string; some: string; folded: string },
  { from = 1, to = 0, n, total }: DrawnSteps,
  all: number,
): string {
  const put = (text: string, x: Record<string, number>) => text.replace(/\{(\w+)\}/g, (_, k: string) => String(x[k]));
  return [
    total ? put(to < from ? words.some : words.range, { from, to, n, total }) : '',
    all > total ? put(words.folded, { n: all - total }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

type LineWords = { wgWindowPos: string; wgWindowSome: string; wgWindowFolded: string };

/** The line for the cards of a view; '' while it has no more steps than are drawn at a time. */
export function stepsLine(t: LineWords, part: DrawnSteps, all: number, inOrder = true): string {
  const words = { range: t.wgWindowPos, some: t.wgWindowSome, folded: t.wgWindowFolded };
  return all > PAGE ? windowLine(words, inOrder ? part : { n: part.n, total: part.total }, all) : '';
}

type Rows = readonly { kind: string }[];

/** The line for the Tree's rows, from its first. */
export function treeLine(t: LineWords, drawn: Rows, open: Rows, all: number): string {
  const steps = (rows: Rows) => rows.filter((r) => r.kind === 'node').length;
  const n = steps(drawn);
  return stepsLine(t, { from: 1, to: n, n, total: steps(open) }, all);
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
