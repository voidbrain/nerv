// F-160-T02: pure deterministic swimlane + dependency-layer layout for the Workshop work graph (mirrors bricks
// bx-work-graph layout contract: left-to-right layers by dependency depth, one row per swimlane, safe against cycles).
import type { WorkGraphEdge, WorkGraphNode } from '../../src/live-index.ts';

export type WorkGraphGroupBy = 'lane' | 'repo';

export interface PlacedNode {
  node: WorkGraphNode;
  lane: string;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedLane {
  id: string;
  label: string;
  y: number;
  height: number;
}

export interface PlacedEdge {
  edge: WorkGraphEdge;
  path: string;
  critical: boolean;
}

export interface WorkGraphLayout {
  width: number;
  height: number;
  lanes: PlacedLane[];
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

const NODE_W = 196;
const NODE_H = 66;
const COL_GAP = 48;
const ROW_GAP = 16;
const LANE_PAD = 14;
const LANE_LABEL_W = 112;
const PAD_X = 16;
const PAD_Y = 12;

export function layoutWorkGraph(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  groupBy: WorkGraphGroupBy,
): WorkGraphLayout {
  if (!nodes.length) return { width: 320, height: 120, lanes: [], nodes: [], edges: [] };

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const preds = new Map<string, string[]>();
  for (const n of nodes) preds.set(n.id, []);
  for (const e of edges) {
    if (nodeMap.has(e.from) && nodeMap.has(e.to)) preds.get(e.to)!.push(e.from);
  }

  // Deterministic topological depth (longest incoming chain), cycle-safe via visiting guard.
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxP = -1;
    for (const p of preds.get(id) ?? []) {
      maxP = Math.max(maxP, layerOf(p));
    }
    visiting.delete(id);
    const d = maxP + 1;
    depth.set(id, d);
    return d;
  };
  for (const n of nodes) layerOf(n.id);

  // Group nodes into swimlanes.
  const laneKey = (n: WorkGraphNode) => (groupBy === 'repo' ? n.repo : n.lane);
  const laneOrder = [...new Set(nodes.map(laneKey))].sort((a, b) => a.localeCompare(b));
  const placedLanes: PlacedLane[] = [];
  const placedNodes: PlacedNode[] = [];
  let maxLayer = 0;
  let curY = PAD_Y;

  for (const laneId of laneOrder) {
    const inLane = nodes.filter((n) => laneKey(n) === laneId);
    const byLayer = new Map<number, WorkGraphNode[]>();
    for (const n of inLane) {
      const l = depth.get(n.id) ?? 0;
      maxLayer = Math.max(maxLayer, l);
      if (!byLayer.has(l)) byLayer.set(l, []);
      byLayer.get(l)!.push(n);
    }
    let maxStack = 1;
    for (const list of byLayer.values()) {
      list.sort((a, b) => Number(b.onCriticalPath) - Number(a.onCriticalPath) || a.id.localeCompare(b.id));
      maxStack = Math.max(maxStack, list.length);
    }
    const laneHeight = LANE_PAD * 2 + maxStack * NODE_H + (maxStack - 1) * ROW_GAP;
    placedLanes.push({ id: laneId, label: laneId, y: curY, height: laneHeight });

    for (const [layer, list] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
      list.forEach((node, idx) => {
        placedNodes.push({
          node,
          lane: laneId,
          layer,
          x: PAD_X + LANE_LABEL_W + layer * (NODE_W + COL_GAP),
          y: curY + LANE_PAD + idx * (NODE_H + ROW_GAP),
          width: NODE_W,
          height: NODE_H,
        });
      });
    }
    curY += laneHeight + 8;
  }

  const placedById = new Map(placedNodes.map((p) => [p.node.id, p]));
  const placedEdges: PlacedEdge[] = [];
  for (const edge of edges) {
    const a = placedById.get(edge.from);
    const b = placedById.get(edge.to);
    if (!a || !b) continue;
    const x1 = a.x + a.width;
    const y1 = a.y + a.height / 2;
    const x2 = b.x;
    const y2 = b.y + b.height / 2;
    const dx = Math.max(28, Math.abs(x2 - x1) * 0.45);
    const path =
      x2 >= x1
        ? `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`
        : `M ${x1} ${y1} C ${x1 + 36} ${y1 - 36}, ${x2 - 36} ${y2 - 36}, ${x2} ${y2}`;
    placedEdges.push({ edge, path, critical: a.node.onCriticalPath && b.node.onCriticalPath });
  }

  const width = PAD_X * 2 + LANE_LABEL_W + (maxLayer + 1) * NODE_W + maxLayer * COL_GAP;
  const height = Math.max(120, curY + PAD_Y);
  return { width, height, lanes: placedLanes, nodes: placedNodes, edges: placedEdges };
}
