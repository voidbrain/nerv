/**
 * F-158-T02: pure builder for the dashboard model-routing graph. Nodes by column and allowed links come from settings
 * (Casper reaches only local); recent decisions come from stored usage records and carry only ids, times, codes and
 * model names (never request words). Browser-safe: no Node built-ins.
 */
import { DEFAULT_OPUS } from './cloud-models.ts';
import type { Models } from './model.ts';
import type { UsageRecord } from './model-usage.ts';
import type { Pilot } from './pilots.ts';
import { parseRouteDecision, type RouteDecision } from './route-decision.ts';

export const ROUTING_COLUMNS = ['request', 'pilot', 'role', 'route', 'model'] as const;
export type RoutingColumn = (typeof ROUTING_COLUMNS)[number];
export const MAX_ROUTING_DECISIONS = 20;
const MAX_USAGE_PAGES = 5;

export interface RoutingNode {
  id: string;
  label: string;
}

export interface RoutingLink {
  from: string;
  to: string;
}

export interface RoutingDecisionEntry extends RouteDecision {
  id: string;
  at: string;
}

export interface RoutingGraph {
  columns: Record<RoutingColumn, RoutingNode[]>;
  links: RoutingLink[];
  decisions: RoutingDecisionEntry[];
}

export interface RoutingGraphInput {
  models: Models;
  pilots?: readonly Pilot[];
  misatoName?: string;
  records?: readonly UsageRecord[];
}

const VALID_ID = /^[A-Za-z0-9_-]{1,100}$/;
const VALID_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** Reads up to {@link MAX_ROUTING_DECISIONS} usage records with valid decisions, scanning at most five pages. */
export async function readRoutedUsage(
  pageOf: (before?: number, limit?: number) => Promise<{ items: UsageRecord[]; next: number | null }>,
): Promise<UsageRecord[]> {
  const out: UsageRecord[] = [];
  let before: number | undefined;
  for (let i = 0; i < MAX_USAGE_PAGES && out.length < MAX_ROUTING_DECISIONS; i++) {
    const page = await pageOf(before, MAX_ROUTING_DECISIONS);
    for (const item of page.items) {
      if (parseRouteDecision(item.decision)) out.push(item);
      if (out.length >= MAX_ROUTING_DECISIONS) break;
    }
    if (page.next === null) break;
    before = page.next;
  }
  return out;
}

/** Builds the configured columns, possible links and bounded recent decisions for the routing graph. */
export function buildRoutingGraph(input: RoutingGraphInput): RoutingGraph {
  const { models, pilots = [], misatoName = 'Misato', records = [] } = input;
  const columns: Record<RoutingColumn, RoutingNode[]> = {
    request: [],
    pilot: [],
    role: [],
    route: [],
    model: [],
  };
  const seenNodes = new Set<string>();
  const addNode = (col: RoutingColumn, label: string): string => {
    const id = `${col}:${label}`;
    if (!seenNodes.has(id)) {
      seenNodes.add(id);
      columns[col].push({ id, label });
    }
    return id;
  };
  const links: RoutingLink[] = [];
  const seenLinks = new Set<string>();
  const addLink = (from: string, to: string): void => {
    const key = `${from}\0${to}`;
    if (!seenLinks.has(key)) {
      seenLinks.add(key);
      links.push({ from, to });
    }
  };

  const hasLocal = Boolean(models.local);
  const hasCloud = Boolean(models.cloud?.enabled);
  const hasSubscription = Boolean(models.subscription?.enabled);

  const activePilots = pilots.filter((p) => !p.retired && ((p.route ?? 'local') === 'cloud' ? hasCloud : hasLocal));
  const consultantRole = models.roles?.consultant;
  const hasGenericConsultant = Boolean(
    consultantRole && ((consultantRole.route ?? 'local') === 'cloud' ? hasCloud : hasLocal),
  );
  const hasMisato = hasLocal || hasCloud || hasSubscription;
  const hasConsultant = hasGenericConsultant || activePilots.length > 0;
  const hasCasper = hasLocal;

  const localRoute = hasLocal ? addNode('route', 'local') : undefined;
  const cloudRoute = hasCloud ? addNode('route', 'cloud') : undefined;
  const subRoute = hasSubscription ? addNode('route', 'subscription') : undefined;

  if (hasMisato) {
    const req = addNode('request', 'misato.step');
    const pilot = addNode('pilot', misatoName);
    const role = addNode('role', 'misato');
    addLink(req, pilot);
    addLink(pilot, role);
    if (localRoute) addLink(role, localRoute);
    if (cloudRoute) addLink(role, cloudRoute);
    if (subRoute) addLink(role, subRoute);
  }

  if (hasConsultant) {
    const asks = ['consultant.advise', 'orchestration.turn'].map((r) => addNode('request', r));
    const role = addNode('role', 'consultant');
    for (const name of [...(hasGenericConsultant ? ['Generic pilot'] : []), ...activePilots.map((p) => p.name)]) {
      const pilot = addNode('pilot', name);
      for (const req of asks) addLink(req, pilot);
      addLink(pilot, role);
    }
    if (localRoute) addLink(role, localRoute);
    if (cloudRoute) addLink(role, cloudRoute);
  }

  if (hasCasper) {
    const req = addNode('request', 'casper.verdict');
    const pilot = addNode('pilot', 'Casper');
    const role = addNode('role', 'casper');
    addLink(req, pilot);
    addLink(pilot, role);
    // Casper sees action arguments, which may be private: always local, never cloud or subscription.
    if (localRoute) addLink(role, localRoute);
  }

  const addRouteModel = (routeId: string | undefined, name: string | undefined) => {
    if (routeId && name) addLink(routeId, addNode('model', name));
  };

  if (localRoute) {
    addRouteModel(localRoute, models.local?.model);
    if (models.roles?.misato?.route === 'local') addRouteModel(localRoute, models.roles.misato.model);
    addRouteModel(localRoute, models.roles?.casper?.model);
    if (consultantRole && (consultantRole.route ?? 'local') === 'local') {
      addRouteModel(localRoute, consultantRole.model);
    }
    for (const p of activePilots) if ((p.route ?? 'local') === 'local') addRouteModel(localRoute, p.model);
    for (const e of models.engines ?? []) {
      if (e.locality === 'local' && e.enabled !== false && e.model) addRouteModel(localRoute, e.model);
    }
  }

  if (cloudRoute) {
    addRouteModel(cloudRoute, models.cloud?.model);
    if (models.roles?.misato?.route === 'cloud') addRouteModel(cloudRoute, models.roles.misato.model);
    if (consultantRole?.route === 'cloud') addRouteModel(cloudRoute, consultantRole.model);
    for (const p of activePilots) if (p.route === 'cloud') addRouteModel(cloudRoute, p.model);
    for (const e of models.engines ?? []) {
      if (e.locality === 'remote' && e.enabled !== false && e.model) addRouteModel(cloudRoute, e.model);
    }
  }

  if (subRoute) {
    if (models.roles?.misato?.route === 'subscription') addRouteModel(subRoute, models.roles.misato.model);
    addRouteModel(subRoute, models.subscription?.model ?? DEFAULT_OPUS);
  }

  const decisions: RoutingDecisionEntry[] = [];
  for (const r of records) {
    if (decisions.length >= MAX_ROUTING_DECISIONS) break;
    const parsed = parseRouteDecision(r.decision);
    if (!parsed || typeof r.id !== 'string' || !VALID_ID.test(r.id)) continue;
    if (typeof r.started !== 'string' || !VALID_TIME.test(r.started) || !Number.isFinite(Date.parse(r.started))) {
      continue;
    }
    decisions.push({ id: r.id, at: r.started, ...parsed });
  }

  return { columns, links, decisions };
}
