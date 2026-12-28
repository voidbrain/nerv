import { baseVersion } from './base-version.ts';
import { isAccent, type Accent } from './dashboard-theme.ts';
import { isHttpsGap, type HttpsGap } from './address-gap.ts';

/** A base's own report of its health (F-036 phase 2): online, or degraded with up to three short reasons. */
export interface BaseHealth {
  state: 'online' | 'degraded';
  reasons: string[];
  /** F-163-T02: the version it runs; an older base says none. */
  version?: string;
  /** F-163-T07: its dashboards' default colour; an older base says none. */
  accent?: Accent;
  /** B-644: why it announces no https address of its dashboard; an older base says none. */
  https?: HttpsGap;
}
/** A peer's report as this base heard it, stamped with this base's clock when it arrived. */
export interface HeardHealth extends BaseHealth {
  at: string;
}
/** Keeps only a well-formed report; reasons are short display text (never instructions), at most three of 200 characters, the version a short name, the colour a known accent, and why it has no https address a known word. */
export function sanitizeHealth(value: unknown): BaseHealth | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const h = value as Record<string, unknown>;
  if (h.state !== 'online' && h.state !== 'degraded') return undefined;
  const reasons = Array.isArray(h.reasons)
    ? h.reasons
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .slice(0, 3)
        .map((r) => r.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200))
    : [];
  const version = baseVersion(h.version);
  return {
    state: h.state,
    reasons: h.state === 'online' ? [] : reasons,
    ...(version ? { version } : {}),
    ...(isAccent(h.accent) ? { accent: h.accent } : {}),
    ...(isHttpsGap(h.https) ? { https: h.https } : {}),
  };
}
