import { DEFAULT_OPUS } from './cloud-models.ts';
import { brainRoute, isMisatoRoute } from './misato-routes.ts';
import type { Models } from './model.ts';

/**
 * F-154-T08: the owner's own Claude subscription as a way for Misato to answer (docs/decisions/claude-subscription-route.md).
 * Off until the owner turns it on. No sign-in and no key is ever here: the claude program keeps its own.
 */
export interface SubscriptionRoute {
  enabled: boolean;
  /** The Claude model it asks; without one, the newest Opus NERV names. */
  model?: string;
}

/** Its place in the model settings. */
export interface SubscriptionModels {
  subscription?: SubscriptionRoute;
}

/**
 * Windows: the claude program was never tried there by NERV. The names it needs to find its sign-in are not passed to it, and
 * its end would not reach what it started.
 */
const onWindows = (on: NodeJS.Platform) => on === 'win32';

/** What a page is told: on or off, and why this computer cannot use it. */
export const subscriptionState = (m: SubscriptionModels, on: NodeJS.Platform = process.platform) => ({
  enabled: m.subscription?.enabled ?? false,
  ...(onWindows(on) ? { notHere: 'windows' as const } : {}),
});

/** Why a change that turns it on is refused on this computer; undefined when it is not. */
export const notHere = (
  change: { subscription?: { enabled?: boolean } },
  on: NodeJS.Platform = process.platform,
): string | undefined =>
  change.subscription?.enabled && onWindows(on) ? 'Your Claude subscription is not available on Windows.' : undefined;

/** Reads `models.subscription`; `known` tells whether NERV may name a Claude model. */
export function parseSubscription(value: unknown, known: (model: string) => boolean): SubscriptionRoute {
  const s = value as Record<string, unknown> | null;
  if (
    !s ||
    typeof s !== 'object' ||
    Array.isArray(s) ||
    Object.keys(s).some((k) => !['enabled', 'model'].includes(k)) ||
    typeof s.enabled !== 'boolean' ||
    (s.model !== undefined && (typeof s.model !== 'string' || !known(s.model)))
  )
    throw new Error('Invalid models.subscription: enabled (true or false) and an optional Claude model.');
  return { enabled: s.enabled, ...(s.model !== undefined ? { model: s.model } : {}) };
}

/** The model Misato uses on a route: its own when the owner chose one for that route, else the route's. */
export function misatoModel(m: Models, route: 'local' | 'cloud' | 'subscription' | undefined): string | undefined {
  const own = m.roles?.misato;
  if (route === 'subscription')
    return (own?.route === route ? own.model : undefined) ?? m.subscription?.model ?? DEFAULT_OPUS;
  return own?.model ?? (route === 'cloud' ? m.cloud?.model : m.local?.model);
}

/**
 * Where the brain plans one step: the route whose rules count, and whether the owner's own Claude subscription is asked
 * (F-154-T08) instead of the API. What the request names comes first, then the base's own setting; watch work stays local.
 */
export function plannedOn(
  models: Models,
  asked: { watch?: unknown; fallbackRoute?: unknown; route?: unknown } = {},
): { route: 'local' | 'cloud' | undefined; subscribed: boolean } {
  if (asked.watch) return { route: 'local', subscribed: false };
  if (asked.fallbackRoute) return { route: 'cloud', subscribed: false };
  if (isMisatoRoute(asked.route))
    return { route: brainRoute(asked.route), subscribed: asked.route === 'claude-subscription' };
  const own = models.roles?.misato?.route;
  if (own === 'subscription') return { route: 'cloud', subscribed: true };
  return {
    route: own ?? (models.local ? 'local' : models.cloud?.enabled ? 'cloud' : undefined),
    subscribed: false,
  };
}
