// F-164 (Workshop v2, one order): the Workshop graph laid out by queue order, not by dependency depth. Cards flow in
// rank order left to right, then the next row (one column on the phone: top to bottom); dependency lines join them.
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
  edge: WorkGraphEdge;
  path: string;
  /** The arrow tip at the dependent card and the unit direction it points in. */
  tip: { x: number; y: number; dx: number; dy: number };
  critical: boolean;
}

export interface WorkGraphLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

export const NODE_W = 196;
const NODE_H = 66;
const COL_GAP = 40;
const ROW_GAP = 30;
const PAD = 12;

/** Places `nodes` in `order` (ids; nodes it does not name follow, by ID), `columns` cards per row. */
export function layoutWorkGraph(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  order: readonly string[],
  columns: number,
): WorkGraphLayout {
  if (!nodes.length) return { width: 320, height: 120, nodes: [], edges: [] };
  const cols = Math.max(1, Math.floor(columns));
  const pos = new Map(order.map((id, i) => [id, i]));
  const sorted = [...nodes].sort(
    (a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
  );
  const placed: PlacedNode[] = sorted.map((node, i) => ({
    node,
    rank: i + 1,
    x: PAD + (i % cols) * (NODE_W + COL_GAP),
    y: PAD + Math.floor(i / cols) * (NODE_H + ROW_GAP),
    width: NODE_W,
    height: NODE_H,
  }));
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const placedEdges: PlacedEdge[] = [];
  for (const edge of edges) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) continue;
    let path: string;
    let tip: PlacedEdge['tip'];
    if (a.y === b.y) {
      const forward = b.x > a.x;
      const x1 = forward ? a.x + a.width : a.x;
      const x2 = forward ? b.x : b.x + b.width;
      const y = a.y + a.height / 2;
      const bend = Math.abs(b.x - a.x) > NODE_W + COL_GAP ? NODE_H / 2 + ROW_GAP / 2 : 0;
      path = `M ${x1} ${y} C ${x1} ${y + bend}, ${x2} ${y + bend}, ${x2} ${y}`;
      tip = bend ? { x: x2, y, dx: 0, dy: -1 } : { x: x2, y, dx: forward ? 1 : -1, dy: 0 };
    } else {
      const down = b.y > a.y;
      const x1 = a.x + a.width / 2;
      const y1 = down ? a.y + a.height : a.y;
      const x2 = b.x + b.width / 2;
      const y2 = down ? b.y : b.y + b.height;
      const dy = (y2 - y1) / 2;
      path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
      tip = { x: x2, y: y2, dx: 0, dy: down ? 1 : -1 };
    }
    placedEdges.push({ edge, path, tip, critical: a.node.onCriticalPath && b.node.onCriticalPath });
  }
  const rows = Math.ceil(placed.length / cols);
  const usedCols = Math.min(cols, placed.length);
  return {
    width: PAD * 2 + usedCols * NODE_W + (usedCols - 1) * COL_GAP,
    height: PAD * 2 + rows * NODE_H + (rows - 1) * ROW_GAP,
    nodes: placed,
    edges: placedEdges,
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
