// F-164-T28 (Workshop v2): the Workshop graph as the situation tree; F-164-T53: its rows packed in queue order (one
// column on the phone), dependency lines and flow lines (queue order, next to next).
import { isOwnersStep, STEP_CATEGORIES, type WorkGraphEdge, type WorkGraphNode } from '../../src/live-index.ts';
import { stepState, toVerify } from '../../src/step-state.ts';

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
  /** F-164-T60: a dependency through hidden steps, drawn dashed. */
  bridged?: boolean;
}

/** F-164-T29: a heading on the stage: a matrix row or column, or a treemap project, area or record. */
export interface LayoutHead {
  kind: 'row' | 'col' | 'macro' | 'project' | 'area' | 'record';
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkGraphLayout {
  width: number;
  height: number;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  heads: LayoutHead[];
  /** F-164-T06: one block per cell of a collapsed matrix column or lane; none in the other layouts. */
  recaps: LayoutRecap[];
}

/** F-164-T06: a collapsed matrix cell's steps, hours left (agent, owner) and owner checks. */
export interface LayoutRecap {
  row: string;
  col: string;
  x: number;
  y: number;
  width: number;
  height: number;
  steps: number;
  agentHours: number;
  ownerHours: number;
  ownerChecks: number;
}

/** F-164-T06: the matrix columns and lanes folded into recaps. */
export interface MatrixCollapsed {
  cols: ReadonlySet<string>;
  rows: ReadonlySet<string>;
}
const NONE_COLLAPSED: MatrixCollapsed = { cols: new Set(), rows: new Set() };

/** Cards: a line of state, repository icon, step ID and hours, then the title on up to three lines (F-164-T67), then
 * the wait before it and the slack (B-236). */
const NODE_W = 220;
const NODE_H = 112;
const COL_GAP = 28;
const ROW_GAP = 26;
const PAD = 12;

/**
 * F-164-T17: how many cards a row holds on a canvas `width` pixels wide shown at `zoom` (at 80% the canvas shows a
 * quarter more of the layout), at least one; 32 is the stage's padding on both sides.
 */
export function columnsFor(width: number, zoom: number): number {
  return Math.max(1, Math.floor((width / zoom - 32 + COL_GAP) / (NODE_W + COL_GAP)));
}

/**
 * F-164-T53 (owner, "Pack rows"), the situation tree: cards fill each row in the queue `order` (nodes it does not name
 * follow, by ID), at most `columns` side by side, so a filter leaves no holes; a node keeps its queue place among the
 * shown nodes as its rank. Dependency lines join prerequisite to dependent; flow lines join each node to the next.
 */
export function layoutSituationTree(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  order: readonly string[],
  columns: number,
): WorkGraphLayout {
  if (!nodes.length) return { width: 320, height: 120, nodes: [], edges: [], heads: [], recaps: [] };
  const cols = Math.max(1, Math.min(Math.floor(columns), nodes.length));
  const queue = queued(nodes, order);
  const placed: PlacedNode[] = queue.map((node, i) => ({
    node,
    rank: i + 1,
    x: PAD + (i % cols) * (NODE_W + COL_GAP),
    y: PAD + Math.floor(i / cols) * (NODE_H + ROW_GAP),
    width: NODE_W,
    height: NODE_H,
  }));
  const rows = Math.ceil(queue.length / cols);
  return {
    width: PAD * 2 + cols * NODE_W + (cols - 1) * COL_GAP,
    height: PAD * 2 + rows * NODE_H + (rows - 1) * ROW_GAP,
    nodes: placed,
    edges: lines(placed, edges, queue),
    heads: [],
    recaps: [],
  };
}

/** B-238: a row's top line and each line of its title. */
const LINE_H = 18;
const ROW_PAD = 6;
/** B-400: a List row on a touch screen keeps a band under its text for its 44 px buttons, and a line more for the top line that wraps in a narrow row. */
export const ROW_BAND_COARSE = 68;
/** B-395 at phone width: a narrow List row keeps its buttons in a band under its text, not beside it, so its top line does not wrap. */
export const ROW_BAND_NARROW = 28;
/** The title's widest average letter, so the estimate never leaves a title cut; F-169-T13 fits the recap with it. */
export const TITLE_CHAR_W = 7.5;
const ROW_GAP_LIST = 12;
/** The gutter right of the rows, the same whatever is shown, so the rows never move. */
const LIST_GUTTER = 96;
const LANE_W = 10;
/** B-397: the first lane's distance from the rows' edge, so a line never reads as another card border. */
const LANE_START = 20;
const PORT_GAP = 6;
const TURN = 4;

/**
 * F-164-T58 (owner, "a simple top down list of the order"), the List layout: one row per node in the queue `order`,
 * top down. B-238 (owner 2026-12-06, "better items on left, lines on right?"): the rows start at the left edge, all
 * one width whatever is shown; each row is two lines or more, the top line then the whole title. Each dependency
 * between rows that are not neighbours runs in a gutter right of the rows, out of the prerequisite's right edge and back
 * into the dependent's, with small rounded corners; lines that overlap take their own lanes, like a git graph.
 * Neighbouring rows join with one short straight line through the gap between them. No flow lines: the row order is
 * the flow. B-395: `controls` is the room a row keeps on its right for its buttons; the title wraps in what is left.
 * B-400: `band` is room added under a row's text for 44 px buttons on a touch screen.
 */
export function layoutList(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  order: readonly string[],
  width: number,
  controls = 0,
  band = 0,
): WorkGraphLayout {
  if (!nodes.length) return { width: 320, height: 120, nodes: [], edges: [], heads: [], recaps: [] };
  const queue = queued(nodes, order);
  const at = new Map(queue.map((n, i) => [n.id, i]));
  const rowW = Math.max(240, width - PAD - LIST_GUTTER);
  const right = PAD + rowW;
  const titleLines = (title: string) => Math.max(1, Math.ceil((title.length * TITLE_CHAR_W) / (rowW - 24 - controls)));
  let y = PAD;
  const placed: PlacedNode[] = queue.map((node, i) => {
    const height = ROW_PAD * 2 + LINE_H * (1 + titleLines(node.title)) + band;
    const p = { node, rank: i + 1, x: PAD, y, width: rowW, height };
    y += height + ROW_GAP_LIST;
    return p;
  });
  const deps = edges
    .filter((e) => at.has(e.from) && at.has(e.to) && e.from !== e.to)
    .map((e) => ({ e, a: at.get(e.from)!, b: at.get(e.to)! }));
  const far = deps.filter((d) => Math.abs(d.a - d.b) > 1);
  // a lane is free again below the last row its line reaches; lines taken top first
  const lanes: number[] = [];
  const laneOf = new Map<WorkGraphEdge, number>();
  for (const d of [...far].sort(
    (p, q) => Math.min(p.a, p.b) - Math.min(q.a, q.b) || Math.max(p.a, p.b) - Math.max(q.a, q.b),
  )) {
    let lane = lanes.findIndex((end) => end < Math.min(d.a, d.b));
    if (lane < 0) lane = lanes.push(0) - 1;
    lanes[lane] = Math.max(d.a, d.b);
    laneOf.set(d.e, lane);
  }
  const laneW = Math.min(LANE_W, (LIST_GUTTER - LANE_START - 8) / Math.max(1, lanes.length));
  // where each line leaves or reaches a row's right edge: spread along it, so arrowheads never sit on each other
  const ports = new Map<number, WorkGraphEdge[]>();
  for (const d of far) for (const i of [d.a, d.b]) ports.set(i, [...(ports.get(i) ?? []), d.e]);
  const portY = (i: number, e: WorkGraphEdge) => {
    const p = placed[i]!;
    const list = ports.get(i)!;
    const step = Math.min(PORT_GAP, (p.height - 8) / list.length);
    return p.y + p.height / 2 + (list.indexOf(e) - (list.length - 1) / 2) * step;
  };
  const out: PlacedEdge[] = deps.map(({ e, a: ia, b: ib }) => {
    const a = placed[ia]!;
    const b = placed[ib]!;
    const critical = a.node.onCriticalPath && b.node.onCriticalPath;
    if (Math.abs(ia - ib) === 1) {
      const down = ib > ia;
      const x = right - 28 - (down ? 0 : 10);
      const y1 = down ? a.y + a.height : a.y;
      const y2 = down ? b.y : b.y + b.height;
      return {
        kind: 'dependency',
        from: e.from,
        to: e.to,
        path: `M ${x} ${y1} L ${x} ${y2}`,
        tip: { x, y: y2, dx: 0, dy: down ? 1 : -1 },
        critical,
        ...(e.bridged && { bridged: true }),
      };
    }
    const y1 = portY(ia, e);
    const y2 = portY(ib, e);
    const x = right + LANE_START + laneOf.get(e)! * laneW;
    const s = y2 > y1 ? 1 : -1;
    return {
      kind: 'dependency',
      from: e.from,
      to: e.to,
      path:
        `M ${right} ${y1} L ${x - TURN} ${y1} Q ${x} ${y1} ${x} ${y1 + s * TURN} ` +
        `L ${x} ${y2 - s * TURN} Q ${x} ${y2} ${x - TURN} ${y2} L ${right} ${y2}`,
      tip: { x: right, y: y2, dx: -1, dy: 0 },
      critical,
      ...(e.bridged && { bridged: true }),
    };
  });
  return {
    width: right + LIST_GUTTER,
    height: y - ROW_GAP_LIST + PAD,
    nodes: placed,
    edges: out,
    heads: [],
    recaps: [],
  };
}

/** Nodes in the queue `order` (nodes it does not name follow, by ID). */
function queued(nodes: readonly WorkGraphNode[], order: readonly string[]): WorkGraphNode[] {
  const pos = new Map(order.map((id, i) => [id, i]));
  return [...nodes].sort(
    (a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
  );
}

/** Dependency lines between placed nodes, and flow lines from each node to the next in the queue. */
function lines(placed: PlacedNode[], edges: readonly WorkGraphEdge[], queue: readonly WorkGraphNode[]): PlacedEdge[] {
  const byId = new Map(placed.map((p) => [p.node.id, p]));
  const out: PlacedEdge[] = [];
  const join = (kind: PlacedEdge['kind'], from: string, to: string, bridged?: boolean) => {
    const a = byId.get(from)!;
    const b = byId.get(to)!;
    out.push({
      kind,
      from,
      to,
      ...route(a, b),
      critical: kind === 'dependency' && a.node.onCriticalPath && b.node.onCriticalPath,
      ...(bridged && { bridged: true }),
    });
  };
  for (const e of edges) if (byId.has(e.from) && byId.has(e.to)) join('dependency', e.from, e.to, e.bridged);
  // F-164-T06: a step folded into a recap has no card, so the flow goes from card to card.
  const shown = queue.filter((n) => byId.has(n.id));
  for (let i = 1; i < shown.length; i++) join('flow', shown[i - 1]!.id, shown[i]!.id);
  return out;
}

/** F-185-T06: rows by queue (NERV's queue state) and by lane (who runs the step) too. F-198-T03: by macro-area. */
export type MatrixRows = 'area' | 'project' | 'queue' | 'lane' | 'macro';
export type MatrixCols = 'state' | 'kanban';
export type KanbanColumn = 'planned' | 'progress' | 'pr' | 'verify' | 'done';
// B-230: a step to verify (F-164-T59) has its own column by State too, never Available.
const STATE_COLUMNS = ['available', 'verify', 'locked', 'blocked', 'done'];
const KANBAN_COLUMNS: KanbanColumn[] = ['planned', 'progress', 'pr', 'verify', 'done'];
const HEAD_W = 150;
/** F-164-T73: the narrowest a Kanban card gets so that every column fits the window. */
const MATRIX_MIN_W = 150;
const HEAD_H = 28;
/** F-164-T06: the width of a collapsed matrix column. */
const COLLAPSED_W = 120;
const CELL_GAP = 8;

/**
 * F-164-T29, the Kanban preset (owner 2026-12-04): done; else In progress while a NERV coding job runs on the step
 * (`running`: "repo:STEP" ids); else In PR when its task names an open PR; else To verify when implemented (F-164-T59);
 * else Planned.
 */
export function kanbanColumn(
  node: Pick<WorkGraphNode, 'id' | 'state' | 'prs' | 'status' | 'claim'>,
  running: ReadonlySet<string>,
  now: Date = new Date(),
): KanbanColumn {
  const s = stepState(node, running, now);
  return s === 'done' || s === 'progress' || s === 'pr' || s === 'verify' ? s : 'planned';
}

/**
 * F-164-T29, the matrix: a row per area ("repo:area"), project, queue or lane (F-185-T06) in the order its first step comes in the queue, a
 * column per state or Kanban column (every column, empty or not); a cell's cards stacked in queue order.
 */
export function layoutMatrix(
  nodes: readonly WorkGraphNode[],
  edges: readonly WorkGraphEdge[],
  order: readonly string[],
  rows: MatrixRows,
  cols: MatrixCols,
  running: ReadonlySet<string>,
  width = Infinity,
  collapsed: MatrixCollapsed = NONE_COLLAPSED,
  queues: ReadonlyMap<string, number> = new Map(),
): WorkGraphLayout {
  const queue = queued(nodes, order);
  const rowOf = (n: WorkGraphNode): string =>
    rows === 'project'
      ? n.repo
      : rows === 'queue'
        ? String(queues.get(n.id) ?? 'none')
        : rows === 'lane'
          ? n.lane
          : rows === 'macro'
            ? macroOf(n)
            : `${n.repo}:${n.area}`;
  const colOf = (n: WorkGraphNode): string =>
    cols === 'kanban' ? kanbanColumn(n, running) : n.state !== 'done' && toVerify(n) ? 'verify' : n.state;
  const colKeys: string[] = cols === 'kanban' ? KANBAN_COLUMNS : STATE_COLUMNS;
  const rowKeys = [...new Set(queue.map(rowOf))];
  const cells = new Map<string, WorkGraphNode[]>();
  for (const n of queue) {
    const k = `${rowOf(n)}\u0000${colOf(n)}`;
    cells.set(k, [...(cells.get(k) ?? []), n]);
  }
  // F-164-T73: the columns share the width they are given, their cards no narrower than MATRIX_MIN_W, no wider than NODE_W.
  // F-164-T06: a collapsed column is COLLAPSED_W wide and the open ones share the rest.
  const open = colKeys.filter((c) => !collapsed.cols.has(c));
  const shut = colKeys.length - open.length;
  const nodeW = Math.max(
    MATRIX_MIN_W,
    Math.min(
      NODE_W,
      Math.floor(
        (width - 2 * PAD - HEAD_W + COL_GAP / 2 - shut * (COLLAPSED_W + COL_GAP)) / Math.max(1, open.length) - COL_GAP,
      ),
    ),
  );
  const colW = (c: string) => (collapsed.cols.has(c) ? COLLAPSED_W : nodeW);
  const colXs: number[] = [];
  colKeys.reduce((x, c) => (colXs.push(x), x + colW(c) + COL_GAP), PAD + HEAD_W + COL_GAP / 2);
  const placed: PlacedNode[] = [];
  const heads: LayoutHead[] = [];
  const recaps: LayoutRecap[] = [];
  const recap = (r: string, c: string, x: number, y: number, w: number, cell: readonly WorkGraphNode[]) => {
    const open = cell.filter((n) => n.state !== 'done');
    const sum = (k: 'agentHours' | 'ownerHours') => open.reduce((t, n) => t + (n[k] ?? 0), 0);
    recaps.push({
      row: r,
      col: c,
      x,
      y,
      width: w,
      height: NODE_H,
      steps: cell.length,
      agentHours: sum('agentHours'),
      ownerHours: sum('ownerHours'),
      ownerChecks: open.filter(isOwnersStep).length,
    });
  };
  let y = PAD + HEAD_H + CELL_GAP;
  for (const r of rowKeys) {
    const lane = collapsed.rows.has(r);
    const tallest = lane
      ? 1
      : Math.max(
          1,
          ...colKeys.filter((c) => !collapsed.cols.has(c)).map((c) => cells.get(`${r}\u0000${c}`)?.length ?? 0),
        );
    const height = tallest * NODE_H + (tallest - 1) * CELL_GAP;
    colKeys.forEach((c, i) => {
      const cell = cells.get(`${r}\u0000${c}`) ?? [];
      if (lane || collapsed.cols.has(c)) {
        if (cell.length) recap(r, c, colXs[i]!, y, colW(c), cell);
        return;
      }
      cell.forEach((node, j) =>
        placed.push({
          node,
          rank: queue.indexOf(node) + 1,
          x: colXs[i]!,
          y: y + j * (NODE_H + CELL_GAP),
          width: nodeW,
          height: NODE_H,
        }),
      );
    });
    heads.push({ kind: 'row', key: r, x: PAD, y, width: HEAD_W, height });
    y += height + ROW_GAP;
  }
  colKeys.forEach((c, i) => heads.push({ kind: 'col', key: c, x: colXs[i]!, y: PAD, width: colW(c), height: HEAD_H }));
  const last = colKeys.length - 1;
  return {
    width: colXs[last]! + colW(colKeys[last]!) + PAD,
    height: y - ROW_GAP + PAD,
    nodes: placed,
    edges: lines(placed, edges, queue),
    heads,
    recaps,
  };
}

/** F-198-T03: a step's macro-area, "unmapped" when it has none. */
export function macroOf(n: Pick<WorkGraphNode, 'macroArea'>): string {
  return n.macroArea || 'unmapped';
}

/** F-198-T03: what the Treemap and the Tree start from: projects (the default) or macro-areas. */
export type WorkGroup = 'project' | 'macro';

type TreemapLevel = { kind: LayoutHead['kind']; key: (n: WorkGraphNode) => string };
/** F-164-T55: the treemap's levels: projects, a project's areas, an area's records; below them a record's steps. */
const TREEMAP_LEVELS: TreemapLevel[] = [
  { kind: 'project', key: (n) => n.repo },
  { kind: 'area', key: (n) => `${n.repo}:${n.area}` },
  { kind: 'record', key: (n) => `${n.repo}:${n.parent ?? n.stepId}` },
];
/** F-198-T03: grouped by macro-area, the macro-areas come first, then the levels above. */
const MACRO_LEVELS: TreemapLevel[] = [{ kind: 'macro', key: macroOf }, ...TREEMAP_LEVELS];

/** Boxes for weighted items, near square: the items halved by weight along the longer side, again and again. */
function treemapBoxes(
  items: readonly { key: string; weight: number }[],
  x: number,
  y: number,
  w: number,
  h: number,
  out: { key: string; x: number; y: number; width: number; height: number }[],
): void {
  if (items.length === 1) {
    out.push({ key: items[0]!.key, x, y, width: w, height: h });
    return;
  }
  const total = items.reduce((s, i) => s + i.weight, 0);
  let cut = 1;
  let first = items[0]!.weight;
  while (cut < items.length - 1 && first + items[cut]!.weight <= total / 2) first += items[cut++]!.weight;
  const share = first / total;
  if (w >= h) {
    treemapBoxes(items.slice(0, cut), x, y, w * share, h, out);
    treemapBoxes(items.slice(cut), x + w * share, y, w * (1 - share), h, out);
  } else {
    treemapBoxes(items.slice(0, cut), x, y, w, h * share, out);
    treemapBoxes(items.slice(cut), x, y + h * share, w, h * (1 - share), out);
  }
}

/**
 * F-164-T55 (owner, "Drill-down"), the treemap one level at a time: with an empty `path` the projects; with
 * [project] its areas; with [project, area] the area's records; with [project, area, record] the record's steps as
 * cards. Every box is sized by its hours left (an unestimated or done step counts a little, so it still shows). No
 * lines: selecting a step highlights its lineage instead.
 */
export function layoutTreemap(
  nodes: readonly WorkGraphNode[],
  width: number,
  height: number,
  path: readonly string[],
  size: TreemapSize = 'hours',
  group: WorkGroup = 'project',
): WorkGraphLayout {
  const levels = group === 'macro' ? MACRO_LEVELS : TREEMAP_LEVELS;
  // F-164-T84: by hours left (a done step a quarter, an unestimated one half an hour), or one per step.
  const weight = (n: WorkGraphNode) =>
    size === 'steps' ? 1 : n.state === 'done' ? 0.25 : Math.max(n.remainingHours ?? 0, 0.5);
  const level = Math.min(path.length, levels.length);
  const inside = nodes.filter((n) => path.every((k, i) => levels[i]?.key(n) === k));
  const keyOf = level < levels.length ? levels[level]!.key : (n: WorkGraphNode) => n.id;
  const groups = new Map<string, number>();
  for (const n of inside) groups.set(keyOf(n), (groups.get(keyOf(n)) ?? 0) + weight(n));
  const boxes: { key: string; x: number; y: number; width: number; height: number }[] = [];
  const items = [...groups]
    .map(([key, w]) => ({ key, weight: w }))
    .sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key));
  if (items.length) treemapBoxes(items, 0, 0, width, height, boxes);
  if (level === levels.length) {
    const byId = new Map(inside.map((n) => [n.id, n]));
    const placed = boxes.map((b) => ({
      node: byId.get(b.key)!,
      rank: 0,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
    }));
    return { width, height, nodes: placed, edges: [], heads: [], recaps: [] };
  }
  return {
    width,
    height,
    nodes: [],
    edges: [],
    heads: boxes.map((b) => ({ kind: levels[level]!.kind, ...b })),
    recaps: [],
  };
}

/** F-164-T74: what the treemap's boxes are coloured by. */
export type TreemapColour = 'project' | 'area' | 'category';
/** F-164-T84: what sizes the treemap's boxes. */
export type TreemapSize = 'hours' | 'steps';

/**
 * F-164-T74: the key a treemap box is coloured by, a project or a first-level area; null for a project box coloured by
 * area, which holds many. `path` is the level open, as layoutTreemap takes it. F-164-T80: by category, a step's
 * category, and a box's the most common among its `nodes` (a tie goes to the first in the categories' order).
 */
export function treemapColourKey(
  by: TreemapColour,
  box: Pick<LayoutHead, 'kind' | 'key'> | WorkGraphNode,
  path: readonly string[],
  nodes: readonly WorkGraphNode[] = [],
): string | null {
  if (by === 'category') {
    if ('id' in box) return box.category ?? null;
    const level = MACRO_LEVELS.find((l) => l.kind === box.kind)!;
    const count = new Map<string, number>();
    for (const n of nodes)
      if (n.category && level.key(n) === box.key) count.set(n.category, (count.get(n.category) ?? 0) + 1);
    const most = Math.max(0, ...count.values());
    return STEP_CATEGORIES.find((c) => most > 0 && count.get(c) === most) ?? null;
  }
  const repoOf = (key: string) => key.split(':')[0]!;
  if ('id' in box) return by === 'project' ? box.repo : box.area;
  // F-198-T03: a macro-area box holds many projects and areas, so none.
  if (box.kind === 'macro') return null;
  if (by === 'project') return repoOf(box.key);
  if (box.kind === 'project') return null;
  // A record box sits under its area, the last level open.
  const area = box.kind === 'area' ? box.key : (path.at(-1) ?? '');
  return area.slice(area.indexOf(':') + 1) || null;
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

/**
 * F-164-T11: where a proposal's `doc` opens: a docs/ Markdown path of the same repository in the panel (written from
 * the repository's root, as a step's proposals field is, or relative to the file the block is in), a web address
 * outside; else nowhere.
 */
export function proposalDocTarget(file: string, doc: string | null): { inside: string } | { outside: string } | null {
  if (!doc) return null;
  if (/^https?:\/\//.test(doc)) return { outside: doc };
  const inside = doc.startsWith('docs/') ? resolveDocLink('x', doc) : resolveDocLink(file, doc);
  return inside ? { inside } : null;
}

/** A run of steps folded into one inline block: how many, and their remaining hours. */
export interface WindowBlock {
  count: number;
  hours: number;
}

/**
 * F-164-T20, F-164-T21 (owner 2026-12-05, option A): a window of `size` steps moves through the order (`start`, kept
 * on a multiple of `size` and inside the list); the steps before and after it fold into one block each, unless that
 * block is open; Expand all shows every step. Done steps are left out unless shown.
 */
export function windowSteps<T extends { state: string; remainingHours: number | null }>(
  ordered: readonly T[],
  opts: { showDone: boolean; expanded: boolean; start: number; openBefore: boolean; openAfter: boolean; size: number },
): { visible: T[]; before: WindowBlock | null; after: WindowBlock | null; from: number; to: number; total: number } {
  const shown = opts.showDone ? [...ordered] : ordered.filter((n) => n.state !== 'done');
  const total = shown.length;
  if (opts.expanded || total <= opts.size)
    return { visible: shown, before: null, after: null, from: total ? 1 : 0, to: total, total };
  const lastStart = Math.floor((total - 1) / opts.size) * opts.size;
  const start = Math.min(lastStart, Math.max(0, Math.floor(opts.start / opts.size) * opts.size));
  const end = Math.min(total, start + opts.size);
  const lo = opts.openBefore ? 0 : start;
  const hi = opts.openAfter ? total : end;
  const block = (part: readonly T[]): WindowBlock | null =>
    part.length
      ? { count: part.length, hours: Math.round(part.reduce((a, n) => a + (n.remainingHours ?? 0), 0) * 10) / 10 }
      : null;
  return {
    visible: shown.slice(lo, hi),
    before: block(shown.slice(0, lo)),
    after: block(shown.slice(hi)),
    from: start + 1,
    to: end,
    total,
  };
}

/** F-164: a step's lineage: itself, every prerequisite it waits for and every step that waits for it, all levels. */
export function lineage(nodes: readonly { id: string; dependsOn: string[] }[], id: string): Set<string> {
  return new Set(lineageRoles(nodes, id).keys());
}

/** F-164-T19: where a step stands to the focused one: itself, a step it needs, or a step that waits on it. */
export type LineageRole = 'self' | 'needs' | 'waits' | 'same';

/** F-164-T32: what hover and focus highlight: the dependency chain, the step's area or its record. */
export type HighlightMode = 'chain' | 'area' | 'record';

/** The steps a focused one highlights in `mode`: its chain (F-164-T19), or the others of its project's area or record. */
export function highlightRoles(
  nodes: readonly { id: string; repo: string; parent: string | null; area: string; dependsOn: string[] }[],
  id: string,
  mode: HighlightMode,
): Map<string, LineageRole> {
  if (mode === 'chain') return lineageRoles(nodes, id);
  const focus = nodes.find((n) => n.id === id);
  const key = (n: (typeof nodes)[number]) => `${n.repo}\u0000${mode === 'area' ? n.area : n.parent}`;
  const out = new Map<string, LineageRole>([[id, 'self']]);
  if (focus) for (const n of nodes) if (n.id !== id && key(n) === key(focus)) out.set(n.id, 'same');
  return out;
}

/** The focused step's lineage with each step's role: what it needs upstream, what waits on it downstream. */
export function lineageRoles(
  nodes: readonly { id: string; dependsOn: string[] }[],
  id: string,
): Map<string, LineageRole> {
  const up = new Map(nodes.map((n) => [n.id, n.dependsOn]));
  const down = new Map<string, string[]>();
  for (const n of nodes) for (const p of n.dependsOn) down.set(p, [...(down.get(p) ?? []), n.id]);
  const out = new Map<string, LineageRole>([[id, 'self']]);
  for (const [edges, role] of [
    [up, 'needs'],
    [down, 'waits'],
  ] as const) {
    const queue = [id];
    while (queue.length)
      for (const next of edges.get(queue.shift()!) ?? [])
        if (!out.has(next)) {
          out.set(next, role);
          queue.push(next);
        }
  }
  return out;
}

/**
 * F-164-T19: a line's part in the highlight: a dependency line among the steps the focused one needs is "needs", among
 * those waiting on it "waits", between two other highlighted steps "same" (F-164-T32); an order line into or out of the focused step is "order"; any other line none (dims).
 */
export function lineRole(
  e: Pick<PlacedEdge, 'kind' | 'from' | 'to'>,
  roles: ReadonlyMap<string, LineageRole>,
  focus: string,
): 'needs' | 'waits' | 'same' | 'order' | null {
  if (e.kind === 'flow') return e.from === focus || e.to === focus ? 'order' : null;
  const from = roles.get(e.from);
  const to = roles.get(e.to);
  if (from === 'needs' && (to === 'needs' || to === 'self')) return 'needs';
  if (to === 'waits' && (from === 'waits' || from === 'self')) return 'waits';
  return from && to ? 'same' : null;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
export interface Seen {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * B-217: the part of the stage the line canvas covers, in stage pixels: what the clips (window, scroll boxes) show of
 * the stage, plus `margin` each way, inside the stage. Kept while what shows stays inside `current`, so a short scroll
 * draws nothing again.
 */
export function seenWindow(
  stage: Box,
  clips: readonly Box[],
  zoom: number,
  size: { width: number; height: number },
  current: Seen,
  margin = 400,
): Seen {
  const left = Math.max(stage.left, ...clips.map((c) => c.left));
  const top = Math.max(stage.top, ...clips.map((c) => c.top));
  const right = Math.min(stage.right, ...clips.map((c) => c.right));
  const bottom = Math.min(stage.bottom, ...clips.map((c) => c.bottom));
  if (right <= left || bottom <= top) return { x: 0, y: 0, width: 0, height: 0 };
  const x0 = (left - stage.left) / zoom;
  const y0 = (top - stage.top) / zoom;
  const x1 = (right - stage.left) / zoom;
  const y1 = (bottom - stage.top) / zoom;
  const inside =
    current.width > 0 &&
    x0 >= current.x &&
    y0 >= current.y &&
    x1 <= current.x + current.width &&
    y1 <= current.y + current.height;
  if (inside) return current;
  const x = Math.max(0, Math.floor(x0 - margin));
  const y = Math.max(0, Math.floor(y0 - margin));
  return {
    x,
    y,
    width: Math.max(0, Math.min(size.width, Math.ceil(x1 + margin)) - x),
    height: Math.max(0, Math.min(size.height, Math.ceil(y1 + margin)) - y),
  };
}

/** F-164-T46: one row of a step's branch extract: a step and its level from the step (1 is a direct link). */
export interface BranchRow {
  id: string;
  depth: number;
}

const BRANCH_ROWS = 24;

/**
 * F-164-T46: a step's branches as a small tree: what it needs (its prerequisites, theirs below each) and what waits
 * on it (the steps that depend on it, theirs below each), each step once, at most 24 rows in all; `more` counts the
 * rest.
 */
export function branchRows(
  nodes: readonly { id: string; dependsOn: string[] }[],
  id: string,
): { needs: BranchRow[]; waits: BranchRow[]; more: number } {
  const up = new Map(nodes.map((n) => [n.id, n.dependsOn]));
  const down = new Map<string, string[]>();
  for (const n of nodes) for (const p of n.dependsOn) down.set(p, [...(down.get(p) ?? []), n.id]);
  const seen = new Set([id]);
  const walk = (edges: Map<string, string[]>, from: string, depth: number, out: BranchRow[]) => {
    for (const next of edges.get(from) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        out.push({ id: next, depth });
        walk(edges, next, depth + 1, out);
      }
  };
  const needs: BranchRow[] = [];
  const waits: BranchRow[] = [];
  walk(up, id, 1, needs);
  walk(down, id, 1, waits);
  const keepNeeds = Math.min(needs.length, Math.max(BRANCH_ROWS - waits.length, BRANCH_ROWS / 2));
  const keepWaits = Math.min(waits.length, BRANCH_ROWS - keepNeeds);
  return {
    needs: needs.slice(0, keepNeeds),
    waits: waits.slice(0, keepWaits),
    more: needs.length - keepNeeds + waits.length - keepWaits,
  };
}
