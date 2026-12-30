/**
 * F-158-T01: what the router decided for one call, kept as hops with a reason code each. It is built when the route is
 * chosen and stored as it was, never recomputed from the config of a later day. It holds names and codes only: no
 * prompt, no reply, no tool argument.
 */
import type { UsageObservation, UsedRoute } from './model-usage.ts';

export const ROUTE_REASONS = [
  'cloud-enabled-for-role',
  'cheapest-passing-model',
  'local-budget-used-up',
  'local-category-denied',
  'local-by-owner-choice',
  'cloud-by-owner-choice',
  'subscription-by-owner-choice',
  'casper-always-local',
  'fallback-after-failure',
] as const;
export type RouteReason = (typeof ROUTE_REASONS)[number];

export interface RouteHop {
  from: 'role' | 'route';
  to: 'route' | 'model';
  reason: RouteReason;
}

export interface RouteDecision {
  sortieId: string | null;
  /** The brain method that asked: misato.step, consultant.advise, casper.verdict. */
  request: string;
  pilot: string;
  role: string;
  route: UsedRoute;
  model: string;
  hops: RouteHop[];
}

export interface RouteChoice {
  sortieId?: string | undefined;
  request: string;
  pilot: string;
  role: string;
  route: UsedRoute;
  model: string;
  cloudEnabledForRole?: boolean;
  /** The pilot's model is the cheapest one that passed its tests (F-155). */
  selectedByCost?: boolean;
  budgetUsedUp?: boolean;
  categoryDenied?: boolean;
  fallbackAfterFailure?: boolean;
  /** F-011-T20: the owner asked for this route for this one request. */
  chosen?: boolean;
}

/** One decision from what the router knew at that moment. */
export function decideRouteHops(c: RouteChoice): RouteDecision {
  if (c.role === 'casper' && c.route !== 'local') throw new Error('Casper is always local.');
  const route: RouteReason =
    c.role === 'casper'
      ? 'casper-always-local'
      : c.fallbackAfterFailure
        ? 'fallback-after-failure'
        : c.route === 'subscription'
          ? 'subscription-by-owner-choice'
          : c.route === 'cloud'
            ? c.chosen
              ? 'cloud-by-owner-choice'
              : 'cloud-enabled-for-role'
            : c.budgetUsedUp
              ? 'local-budget-used-up'
              : c.categoryDenied
                ? 'local-category-denied'
                : 'local-by-owner-choice';
  const model: RouteReason = c.fallbackAfterFailure
    ? 'fallback-after-failure'
    : c.selectedByCost
      ? 'cheapest-passing-model'
      : route;
  return {
    sortieId: c.sortieId ?? null,
    request: c.request,
    pilot: c.pilot,
    role: c.role,
    route: c.route,
    model: c.model,
    hops: [
      { from: 'role', to: 'route', reason: route },
      { from: 'route', to: 'model', reason: model },
    ],
  };
}

const ROLES: Record<string, string> = {
  'misato.step': 'misato',
  'misato.picture': 'misato',
  'consultant.advise': 'consultant',
  'orchestration.turn': 'consultant',
  'casper.verdict': 'casper',
};

/**
 * What the brain process sends back about a model call that has just ended: its usage (`accounting`) and its decision:
 * who asked (the pilot
 * the call is marked with), the route and model the call used, and the one cloud re-ask Misato makes after a measured local failure.
 * Nothing is recorded for a call that never reached a route (no observation), for a role that has no decision, or for
 * watch work, which is local by a rule and has no code.
 */
export function routed(
  method: string,
  who: { pilot: string; sortieId?: string } | undefined,
  params: Record<string, unknown>,
  context: { observation: UsageObservation | null },
): { accounting: UsageObservation | null; decision?: RouteDecision } {
  const o = context.observation;
  const role = ROLES[method];
  const accounting = { accounting: o };
  if (!o || !who || !role || params.watch) return accounting;
  try {
    return {
      ...accounting,
      decision: decideRouteHops({
        sortieId: who.sortieId,
        request: method,
        pilot: who.pilot,
        role,
        route: o.route,
        model: o.returnedModel ?? o.requestedModel,
        fallbackAfterFailure: role === 'misato' && params.fallbackRoute === 'cloud',
        chosen: role === 'misato' && params.route !== undefined,
      }),
    };
  } catch {
    return accounting; // a route the rules forbid (Casper on the cloud) is not a decision to keep
  }
}

const NAME = /^[\p{L}\p{M}\p{N}_ .:/@+-]{1,100}$/u;
const KEYS = 'hops,model,pilot,request,role,route,sortieId';

/** A decision from outside, or null: only these keys, bounded names and known codes ever reach the store. */
export function parseRouteDecision(value: unknown): RouteDecision | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const d = value as Record<string, unknown>;
  if (Object.keys(d).sort().join() !== KEYS) return null;
  const names = [d.request, d.pilot, d.role, d.model];
  if (names.some((n) => typeof n !== 'string' || !NAME.test(n))) return null;
  if (d.sortieId !== null && (typeof d.sortieId !== 'string' || !NAME.test(d.sortieId))) return null;
  if (d.route !== 'local' && d.route !== 'cloud' && d.route !== 'subscription') return null;
  if (!Array.isArray(d.hops) || d.hops.length !== 2) return null;
  const hops: RouteHop[] = [];
  for (const h of d.hops as Record<string, unknown>[]) {
    if (!h || typeof h !== 'object' || Object.keys(h).sort().join() !== 'from,reason,to') return null;
    if (!(ROUTE_REASONS as readonly unknown[]).includes(h.reason)) return null;
    hops.push({ from: h.from as RouteHop['from'], to: h.to as RouteHop['to'], reason: h.reason as RouteReason });
  }
  const [a, b] = hops as [RouteHop, RouteHop];
  if (a.from !== 'role' || a.to !== 'route' || b.from !== 'route' || b.to !== 'model') return null;
  return {
    sortieId: d.sortieId as string | null,
    request: d.request as string,
    pilot: d.pilot as string,
    role: d.role as string,
    route: d.route,
    model: d.model as string,
    hops,
  };
}
