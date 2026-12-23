/**
 * F-268-T07 (owner 2026-12-23, "OK but i can override"): at 90% of a subscription's five-hour window nothing new starts
 * on it, until the window renews or the owner says Go on anyway. One number and one reading for the queues, and for
 * Misato's keeper jobs (F-192-T01). Plain TypeScript, no framework.
 */
import type { AllowanceSnapshot } from './usage-allowance.ts';

export const WINDOW_HOLD_PERCENT = 90;
const WINDOW_MINUTES = 300;
/** Older than this, a reading says nothing of the window now. */
const READ_WITHIN_MS = 24 * 60 * 60_000;

/** The subscriptions whose window NERV reads. */
export const SUBSCRIPTIONS = ['claude', 'codex'] as const;
export type Subscription = (typeof SUBSCRIPTIONS)[number];
export const SUBSCRIPTION_NAME: Record<Subscription, string> = { claude: 'Claude', codex: 'Codex' };

/** The subscription a runner's jobs spend; null: the API key, a local model or an agent whose use nobody reports. */
export const subscriptionOf = (runner: string): Subscription | null => SUBSCRIPTIONS.find((s) => s === runner) ?? null;

export type WindowUse = { state: 'unread' } | { state: 'free' } | { state: 'held'; percent: number; until: string };

/** The provider's five-hour window at `now` (ms). One that renewed after its last reading is free. */
export function windowUse(provider: Subscription, snapshots: readonly AllowanceSnapshot[], now: number): WindowUse {
  const last = snapshots.find((s) => s.provider === provider);
  if (!last || now - Date.parse(last.observedAt) > READ_WITHIN_MS) return { state: 'unread' };
  const window = last.buckets.find((b) => b.windowMinutes === WINDOW_MINUTES);
  if (!window || window.usedPercent < WINDOW_HOLD_PERCENT) return { state: 'free' };
  const until = window.resetsAt ?? new Date(Date.parse(last.observedAt) + WINDOW_MINUTES * 60_000).toISOString();
  return Date.parse(until) > now ? { state: 'held', percent: window.usedPercent, until } : { state: 'free' };
}

/** The owner's press: go on past 90% of a subscription's window, or take that back. */
export interface GoOn {
  provider: Subscription;
  on: boolean;
}
export function parseGoOn(value: unknown): GoOn {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Object.keys(v).some((k) => k !== 'provider' && k !== 'on') ||
    !SUBSCRIPTIONS.includes(v.provider as Subscription) ||
    typeof v.on !== 'boolean'
  )
    throw new Error('Go on anyway takes provider (claude or codex) and on.');
  return { provider: v.provider as Subscription, on: v.on };
}

/** queue.go_on's arguments: until when the subscription's queues go on; null: 90% holds again. */
export type GoOnAction = { provider: Subscription; until: string | null };
export function parseGoOnAction(args: Record<string, unknown>): GoOnAction {
  if (
    Object.keys(args).some((k) => k !== 'provider' && k !== 'until') ||
    !SUBSCRIPTIONS.includes(args.provider as Subscription) ||
    (args.until !== null && (typeof args.until !== 'string' || Number.isNaN(Date.parse(args.until))))
  )
    throw new Error('queue.go_on takes provider and until.');
  return args as unknown as GoOnAction;
}
