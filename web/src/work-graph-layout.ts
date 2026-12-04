// F-164-T28 (Workshop v2): the Workshop graph as the situation tree: rows by dependency depth, the queue order inside a
// row (one column on the phone), dependency lines and flow lines (queue order, next to next).
import type { WorkGraphEdge, WorkGraphNode } from '../../src/live-index.ts';

export interface PlacedNode {
  node: WorkGraphNode;
  /** 1..n, the node's place in the queue order. */
  rank: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedEdge {
  /** `dependency`: prerequisite to dependent; `flow`: one step to the next in the queue order. */
  kind: 'dependency' | 'flow';
  from: string;
  to: string;
  path: string;
  /** The arrow tip at the second card and the unit direction it points in. */
  tip: { x: number; y: number; dx: number; dy: number };
  critical: boolean;
}

export interface WorkGraphLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

/** Cards: a line of state, repository icon, step ID and hours, then the title on up to two lines. */
const NODE_W = 300;
const NODE_H = 58;
const COL_GAP = 40;
const ROW_GAP = 34;
const PAD = 12;

/**
 * F-164-T28, the situation tree: rows by dependency depth among the shown nodes (top: what can start now; a step sits
 * one row below its deepest prerequisite), the queue `order` inside a row (nodes it does not name follow, by ID), at
 * most `columns` cards side by side (a longer row wraps under itself). A node keeps its queue place as its rank.
 * Dependency lines join prerequisite to dependent; flow lines join each node to the next in the queue.
 */
export function layoutSituationTree(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  order: readonly string[],
  columns: number,
): WorkGraphLayout {
  if (!nodes.length) return { width: 320, height: 120, nodes: [], edges: [] };
  const cols = Math.max(1, Math.floor(columns));
  const pos = new Map(order.map((id, i) => [id, i]));
  const queue = [...nodes].sort(
    (a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
  );
  const ids = new Set(queue.map((n) => n.id));
  const needs = new Map<string, string[]>();
  for (const e of edges) if (ids.has(e.from) && ids.has(e.to)) needs.set(e.to, [...(needs.get(e.to) ?? []), e.from]);
  const depthOf = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const known = depthOf.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0; // a cycle: the line still shows, the layout never hangs
    visiting.add(id);
    const d = Math.max(-1, ...(needs.get(id) ?? []).map(depth)) + 1;
    visiting.delete(id);
    depthOf.set(id, d);
    return d;
  };
  const rows = new Map<number, WorkGraphNode[]>();
  for (const n of queue) rows.set(depth(n.id), [...(rows.get(depth(n.id)) ?? []), n]);
  const placed: PlacedNode[] = [];
  let line = 0;
  let usedCols = 1;
  for (const d of [...rows.keys()].sort((a, b) => a - b)) {
    const row = rows.get(d)!;
    usedCols = Math.max(usedCols, Math.min(cols, row.length));
    row.forEach((node, i) =>
      placed.push({
        node,
        rank: queue.indexOf(node) + 1,
        x: PAD + (i % cols) * (NODE_W + COL_GAP),
        y: PAD + (line + Math.floor(i / cols)) * (NODE_H + ROW_GAP),
        width: NODE_W,
        height: NODE_H,
      }),
    );
    line += Math.ceil(row.length / cols);
  }
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const placedEdges: PlacedEdge[] = [];
  const join = (kind: PlacedEdge['kind'], from: string, to: string) => {
    const a = byId.get(from)!;
    const b = byId.get(to)!;
    placedEdges.push({
      kind,
      from,
      to,
      ...route(a, b),
      critical: kind === 'dependency' && a.node.onCriticalPath && b.node.onCriticalPath,
    });
  };
  for (const e of edges) if (byId.has(e.from) && byId.has(e.to)) join('dependency', e.from, e.to);
  for (let i = 1; i < queue.length; i++) join('flow', queue[i - 1]!.id, queue[i]!.id);
  return {
    width: PAD * 2 + usedCols * NODE_W + (usedCols - 1) * COL_GAP,
    height: PAD * 2 + line * NODE_H + (line - 1) * ROW_GAP,
    nodes: placed,
    edges: placedEdges,
  };
}

/** A curve from card a to card b: side to side within a row (bowed below when cards lie between), else top to bottom. */
function route(a: PlacedNode, b: PlacedNode): Pick<PlacedEdge, 'path' | 'tip'> {
  if (a.y === b.y) {
    const forward = b.x > a.x;
    const x1 = forward ? a.x + a.width : a.x;
    const x2 = forward ? b.x : b.x + b.width;
    const y = a.y + a.height / 2;
    const bend = Math.abs(b.x - a.x) > NODE_W + COL_GAP ? NODE_H / 2 + ROW_GAP / 2 : 0;
    return {
      path: `M ${x1} ${y} C ${x1} ${y + bend}, ${x2} ${y + bend}, ${x2} ${y}`,
      tip: bend ? { x: x2, y, dx: 0, dy: -1 } : { x: x2, y, dx: forward ? 1 : -1, dy: 0 },
    };
  }
  const down = b.y > a.y;
  const x1 = a.x + a.width / 2;
  const y1 = down ? a.y + a.height : a.y;
  const x2 = b.x + b.width / 2;
  const y2 = down ? b.y : b.y + b.height;
  const dy = (y2 - y1) / 2;
  return {
    path: `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`,
    tip: { x: x2, y: y2, dx: 0, dy: down ? 1 : -1 },
  };
}

/** F-164: the record document a node opens in the task panel: its record's file under docs/work/records. */
export function recordDocOf(node: { id: string; repo: string; parent: string | null }): { repo: string; file: string } {
  const record = (node.parent ?? node.id).slice((node.parent ?? node.id).indexOf(':') + 1).replace(/-T\d+$/, '');
  return { repo: node.repo, file: `docs/work/records/${record}.md` };
}

/** A relative Markdown link in `from` resolved to a docs/ path of the same repository, or null (it opens outside). */
export function resolveDocLink(from: string, href: string): string | null {
  if (/^[a-z]+:/i.test(href) || href.startsWith('#') || href.startsWith('/')) return null;
  const target = href.split('#')[0]!;
  if (!target.endsWith('.md')) return null;
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  const path = parts.join('/');
  return path.startsWith('docs/') ? path : null;
}

/** F-164: what the graph shows: done steps only when asked, the next `head` steps, the rest folded into one stack. */
export function stackTail<T extends { state: string; remainingHours: number | null }>(
  ordered: readonly T[],
  opts: { showDone: boolean; expanded: boolean; head: number },
): { visible: T[]; stack: { count: number; hours: number } | null } {
  const shown = opts.showDone ? [...ordered] : ordered.filter((n) => n.state !== 'done');
  if (opts.expanded || shown.length <= opts.head) return { visible: shown, stack: null };
  const tail = shown.slice(opts.head);
  const hours = tail.reduce((a, n) => a + (n.remainingHours ?? 0), 0);
  return { visible: shown.slice(0, opts.head), stack: { count: tail.length, hours: Math.round(hours * 10) / 10 } };
}

/** F-164: a step's lineage: itself, every prerequisite it waits for and every step that waits for it, all levels. */
export function lineage(nodes: readonly { id: string; dependsOn: string[] }[], id: string): Set<string> {
  const up = new Map(nodes.map((n) => [n.id, n.dependsOn]));
  const down = new Map<string, string[]>();
  for (const n of nodes) for (const p of n.dependsOn) down.set(p, [...(down.get(p) ?? []), n.id]);
  const out = new Set<string>([id]);
  for (const edges of [up, down]) {
    const queue = [id];
    while (queue.length)
      for (const next of edges.get(queue.shift()!) ?? [])
        if (!out.has(next)) {
          out.add(next);
          queue.push(next);
        }
  }
  return out;
}
