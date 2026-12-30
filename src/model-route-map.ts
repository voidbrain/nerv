/**
 * F-158-T03: pure layout and path builder for the model-routing topology map (Bricks' bx-topology-map) and its
 * accessible hop list, from GET /api/models/routing. Plain TypeScript, browser-safe.
 */
import { formatDate } from './dates.ts';
import type { Lang } from './lang.ts';
import { routeReason, type RouteVoice } from './route-reasons.ts';
import {
  ROUTING_COLUMNS,
  type RoutingColumn,
  type RoutingDecisionEntry,
  type RoutingGraph,
  type RoutingLink,
  type RoutingNode,
} from './routing-graph.ts';

export type RouteTone = 'accent' | 'ok' | 'warn' | 'danger' | 'info' | 'neutral';

export interface ModelRouteNode {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly state: string;
  readonly tone: RouteTone;
}

export interface ModelRouteLink {
  readonly from: string;
  readonly to: string;
  readonly state: string;
  readonly tone: RouteTone;
}

export interface ModelRoutePacket {
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

export interface ModelRouteStep {
  readonly column: RoutingColumn;
  readonly columnLabel: string;
  readonly nodeId: string;
  readonly label: string;
  readonly reason: string;
  readonly removed: boolean;
}

export interface ModelRouteChoice {
  readonly id: string;
  readonly label: string;
  readonly at: string;
  readonly removedModel: boolean;
}

export interface ModelRouteWords {
  readonly columns: Readonly<Record<RoutingColumn, string>>;
  /** What was asked, by the code the router keeps. */
  readonly requests: Readonly<Record<string, string>>;
  readonly roles: Readonly<Record<string, string>>;
  readonly routes: Readonly<Record<string, string>>;
  readonly chosen: string;
  readonly possible: string;
  readonly removed: string;
  readonly linkTo: string;
  readonly links: string;
  readonly mapLabel: string;
}

export interface ModelRouteOptions {
  readonly selectedDecisionId?: string | null;
  readonly lang: Lang;
  readonly voice: RouteVoice;
  readonly words: ModelRouteWords;
  readonly now?: Date;
  readonly timeZone?: string;
}

export interface ModelRouteView {
  readonly columns: readonly { readonly id: RoutingColumn; readonly label: string }[];
  readonly nodes: readonly ModelRouteNode[];
  readonly links: readonly ModelRouteLink[];
  readonly packets: readonly ModelRoutePacket[];
  readonly height: number;
  readonly label: string;
  readonly labels: { readonly linkTo: string; readonly links: string };
  readonly choices: readonly ModelRouteChoice[];
  readonly activeId: string;
  readonly activeAt: string;
  readonly activeAtIso: string;
  readonly activeAtFull: string;
  readonly path: readonly ModelRouteStep[];
  readonly removedModel: boolean;
}

const COLUMN_X: Readonly<Record<RoutingColumn, number>> = {
  request: 10,
  pilot: 30,
  role: 50,
  route: 70,
  model: 90,
};

const MIN_MAP_HEIGHT = 256;
const ROW_HEIGHT = 72;
const MAP_PADDING = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readNodes(value: unknown): RoutingNode[] | null {
  if (!Array.isArray(value)) return null;
  const out: RoutingNode[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.label !== 'string') return null;
    out.push({ id: item.id, label: item.label });
  }
  return out;
}

function readLinks(value: unknown): RoutingLink[] | null {
  if (!Array.isArray(value)) return null;
  const out: RoutingLink[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.from !== 'string' || typeof item.to !== 'string') return null;
    out.push({ from: item.from, to: item.to });
  }
  return out;
}

function readDecision(value: unknown): RoutingDecisionEntry | null {
  if (!isRecord(value)) return null;
  const { id, at, sortieId, request, pilot, role, route, model, hops } = value;
  if (
    typeof id !== 'string' ||
    typeof at !== 'string' ||
    (sortieId !== null && typeof sortieId !== 'string') ||
    typeof request !== 'string' ||
    typeof pilot !== 'string' ||
    typeof role !== 'string' ||
    (route !== 'local' && route !== 'cloud' && route !== 'subscription') ||
    typeof model !== 'string' ||
    !Array.isArray(hops)
  ) {
    return null;
  }
  return value as unknown as RoutingDecisionEntry;
}

function parseGraph(body: unknown): RoutingGraph | null {
  if (!isRecord(body) || !isRecord(body.columns)) return null;
  const columns = {} as Record<RoutingColumn, RoutingNode[]>;
  for (const col of ROUTING_COLUMNS) {
    const list = readNodes(body.columns[col]);
    if (!list) return null;
    columns[col] = list;
  }
  const links = readLinks(body.links);
  if (!links || !Array.isArray(body.decisions)) return null;
  const decisions: RoutingDecisionEntry[] = [];
  for (const item of body.decisions) {
    const parsed = readDecision(item);
    if (parsed) decisions.push(parsed);
  }
  return { columns, links, decisions };
}

function displayLabel(col: RoutingColumn, raw: string, words: ModelRouteWords): string {
  if (col === 'request') return words.requests[raw] ?? raw;
  if (col === 'role') return words.roles[raw] ?? raw;
  if (col === 'route') return words.routes[raw] ?? raw;
  return raw;
}

function nodeIdOf(col: RoutingColumn, raw: string): string {
  return `${col}:${raw}`;
}

function linkKey(from: string, to: string): string {
  return `${from}\0${to}`;
}

/**
 * Turns GET /api/models/routing into left-to-right column positions for Bricks' bx-topology-map, lights the active
 * decision's path (newest by default), builds packets along it, and produces the readable text list with routeReason
 * per hop. Returns null when nothing is configured and no decision was recorded.
 */
export function modelRouteView(body: unknown, options: ModelRouteOptions): ModelRouteView | null {
  const graph = parseGraph(body);
  if (!graph) return null;
  const { selectedDecisionId, lang, voice, words, now, timeZone } = options;

  const columnNodes: Record<RoutingColumn, RoutingNode[]> = {
    request: [],
    pilot: [],
    role: [],
    route: [],
    model: [],
  };
  const configuredIds = new Set<string>();
  const configuredModels = new Set<string>();

  for (const col of ROUTING_COLUMNS) {
    for (const node of graph.columns[col]) {
      if (configuredIds.has(node.id)) continue;
      configuredIds.add(node.id);
      columnNodes[col].push(node);
      if (col === 'model') configuredModels.add(node.label);
    }
  }

  const active =
    (selectedDecisionId ? graph.decisions.find((d) => d.id === selectedDecisionId) : undefined) ??
    graph.decisions[0] ??
    null;

  const choices: ModelRouteChoice[] = graph.decisions.map((d) => {
    const formatted = formatDate(d.at, lang, { now, timeZone });
    const stamp = formatted.time ? `${formatted.short} ${formatted.time}` : formatted.short;
    const routeText = displayLabel('route', d.route, words);
    const removedModel = !configuredModels.has(d.model);
    const summary = `${stamp} · ${d.pilot} → ${routeText} → ${d.model}`;
    return {
      id: d.id,
      label: removedModel ? `${summary} (${words.removed})` : summary,
      at: d.at,
      removedModel,
    };
  });

  const activeNodeIds = new Set<string>();
  const activeEdges = new Map<string, { from: string; to: string; reason: string }>();
  const path: ModelRouteStep[] = [];
  const packets: ModelRoutePacket[] = [];
  let activeAt = '';
  let activeAtIso = '';
  let activeAtFull = '';
  let removedModel = false;

  if (active) {
    const rawByCol: Record<RoutingColumn, string> = {
      request: active.request,
      pilot: active.pilot,
      role: active.role,
      route: active.route,
      model: active.model,
    };
    const roleHop = active.hops.find((h) => h.from === 'role' && h.to === 'route');
    const modelHop = active.hops.find((h) => h.from === 'route' && h.to === 'model');
    const roleReasonText = roleHop
      ? routeReason(roleHop.reason, { model: active.model, pilot: active.pilot, lang, voice })
      : '';
    const modelReasonText = modelHop
      ? routeReason(modelHop.reason, { model: active.model, pilot: active.pilot, lang, voice })
      : '';

    const activeIds: string[] = [];
    for (const col of ROUTING_COLUMNS) {
      const raw = rawByCol[col];
      const id = nodeIdOf(col, raw);
      const removed = !configuredIds.has(id);
      if (removed) {
        columnNodes[col].push({ id, label: raw });
      }
      activeNodeIds.add(id);
      activeIds.push(id);
      path.push({
        column: col,
        columnLabel: words.columns[col],
        nodeId: id,
        label: displayLabel(col, raw, words),
        reason: col === 'route' ? roleReasonText : col === 'model' ? modelReasonText : '',
        removed,
      });
    }

    const edgeReasons = [words.chosen, words.chosen, roleReasonText || words.chosen, modelReasonText || words.chosen];
    for (let i = 0; i < activeIds.length - 1; i++) {
      const from = activeIds[i]!;
      const to = activeIds[i + 1]!;
      activeEdges.set(linkKey(from, to), { from, to, reason: edgeReasons[i]! });
      packets.push({ id: `${active.id}:${i}`, from, to });
    }

    const formatted = formatDate(active.at, lang, { now, timeZone });
    activeAt = formatted.time ? `${formatted.short} ${formatted.time}` : formatted.short;
    activeAtIso = active.at;
    activeAtFull = formatted.full;
    removedModel = !configuredModels.has(active.model);
  }

  const maxRows = Math.max(0, ...ROUTING_COLUMNS.map((col) => columnNodes[col].length));
  if (maxRows === 0) return null;

  const nodes: ModelRouteNode[] = [];
  for (const col of ROUTING_COLUMNS) {
    const list = columnNodes[col];
    const x = COLUMN_X[col];
    list.forEach((node, index) => {
      const y = Math.round(((index + 1) / (list.length + 1)) * 1000) / 10;
      const lit = activeNodeIds.has(node.id);
      const removed = !configuredIds.has(node.id);
      const tone: RouteTone = lit ? (removed ? 'warn' : 'ok') : 'neutral';
      const state = lit ? (removed ? words.removed : words.chosen) : words.columns[col];
      nodes.push({
        id: node.id,
        label: displayLabel(col, node.label, words),
        x,
        y,
        state,
        tone,
      });
    });
  }

  const seenLinks = new Set<string>();
  const unlitLinks: ModelRouteLink[] = [];
  const litLinks: ModelRouteLink[] = [];

  for (const link of graph.links) {
    const key = linkKey(link.from, link.to);
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    const activeEdge = activeEdges.get(key);
    if (activeEdge) {
      const removed = !configuredIds.has(link.from) || !configuredIds.has(link.to);
      litLinks.push({
        from: link.from,
        to: link.to,
        state: activeEdge.reason,
        tone: removed ? 'warn' : 'ok',
      });
    } else {
      unlitLinks.push({
        from: link.from,
        to: link.to,
        state: words.possible,
        tone: 'neutral',
      });
    }
  }

  for (const [key, edge] of activeEdges) {
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    const removed = !configuredIds.has(edge.from) || !configuredIds.has(edge.to);
    litLinks.push({
      from: edge.from,
      to: edge.to,
      state: edge.reason,
      tone: removed ? 'warn' : 'ok',
    });
  }

  const label = active
    ? `${words.mapLabel}: ${active.pilot} → ${displayLabel('route', active.route, words)} → ${active.model}`
    : words.mapLabel;

  return {
    columns: ROUTING_COLUMNS.map((id) => ({ id, label: words.columns[id] })),
    nodes,
    links: [...unlitLinks, ...litLinks],
    packets,
    height: Math.max(MIN_MAP_HEIGHT, maxRows * ROW_HEIGHT + MAP_PADDING),
    label,
    labels: { linkTo: words.linkTo, links: words.links },
    choices,
    activeId: active?.id ?? '',
    activeAt,
    activeAtIso,
    activeAtFull,
    path,
    removedModel,
  };
}
