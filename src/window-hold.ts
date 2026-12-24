/**
 * F-268-T07 (owner 2026-12-23, "OK but i can override"): at 90% of a subscription's five-hour window nothing new starts
 * on it, until the window renews or the owner says Go on anyway for a queue. One number and one reading for the queues, and for
 * Misato's keeper jobs (F-192-T01). Plain TypeScript, no framework.
 */
import type { AllowanceSnapshot } from './usage-allowance.ts';

export const WINDOW_HOLD_PERCENT = 90;
const WINDOW_MINUTES = 300;
/** Older than this, a reading says nothing of the window now. */
const READ_WITHIN_MS = 24 * 60 * 60_000;
/** How far two clocks, or two readings of one window's end, may differ. A reading dated further ahead is not believed. */
const CLOCK_SLACK_MS = 5 * 60_000;

/** The subscriptions whose window NERV reads. */
export const SUBSCRIPTIONS = ['claude', 'codex'] as const;
export type Subscription = (typeof SUBSCRIPTIONS)[number];
export const SUBSCRIPTION_NAME: Record<Subscription, string> = { claude: 'Claude', codex: 'Codex' };

/** The subscription a runner's jobs spend; null: the API key, a local model or an agent whose use nobody reports. */
export const subscriptionOf = (runner: string): Subscription | null => SUBSCRIPTIONS.find((s) => s === runner) ?? null;

/** A window at 90% or more: until when it holds (ISO), and when its use was read (ISO). */
export interface WindowHold {
  percent: number;
  until: string;
  read: string;
}
export type WindowUse = { state: 'unread' } | { state: 'free' } | ({ state: 'held' } & WindowHold);

/** The provider's five-hour window at `now` (ms). One that renewed after its last reading is free. */
export function windowUse(provider: Subscription, snapshots: readonly AllowanceSnapshot[], now: number): WindowUse {
  const last = snapshots.find((s) => s.provider === provider);
  const observed = Date.parse(last?.observedAt ?? '');
  if (!last || !(now - observed <= READ_WITHIN_MS && observed - now <= CLOCK_SLACK_MS)) return { state: 'unread' };
  const window = last.buckets.find((b) => b.windowMinutes === WINDOW_MINUTES);
  // A reading without that window says nothing of it.
  if (!window) return { state: 'unread' };
  if (window.usedPercent < WINDOW_HOLD_PERCENT) return { state: 'free' };
  // The window ends at most its own length after the reading, whatever reset the reading names.
  const end = observed + WINDOW_MINUTES * 60_000;
  const reset = Date.parse(window.resetsAt ?? '');
  const until = reset < end ? reset : end;
  if (until <= now) return { state: 'free' };
  return { state: 'held', percent: window.usedPercent, until: new Date(until).toISOString(), read: last.observedAt };
}

/**
 * Whether a press that lasts until `pressed` (ISO) is for the window that holds now: a window that ends later is a new
 * one, with its own 90%. A reading that names no reset puts the end later each time, so there the press ends early.
 */
export const isPressedWindow = (pressed: string, hold: WindowHold): boolean =>
  Date.parse(hold.until) - Date.parse(pressed) <= CLOCK_SLACK_MS;

/** The owner's press for one queue: go on past 90% of a subscription's window, or take that back. */
export interface GoOn {
  queue: number;
  provider: Subscription;
  on: boolean;
}
const isQueue = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 8;
export function parseGoOn(value: unknown): GoOn {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Object.keys(v).some((k) => k !== 'queue' && k !== 'provider' && k !== 'on') ||
    !isQueue(v.queue) ||
    !SUBSCRIPTIONS.includes(v.provider as Subscription) ||
    typeof v.on !== 'boolean'
  )
    throw new Error('Go on anyway takes queue (1 to 8), provider (claude or codex) and on.');
  return { queue: v.queue, provider: v.provider as Subscription, on: v.on };
}

/** A queue the owner's Go on anyway moves past 90% of a subscription's window, until when (ISO). */
export interface GoesOn {
  provider: Subscription;
  until: string;
}

/** queue.go_on's arguments: until when the queue goes on past the subscription's 90%; null: 90% holds again. */
export type GoOnAction = { queue: number; provider: Subscription; until: string | null };
export function parseGoOnAction(args: Record<string, unknown>): GoOnAction {
  if (
    Object.keys(args).some((k) => k !== 'queue' && k !== 'provider' && k !== 'until') ||
    !isQueue(args.queue) ||
    !SUBSCRIPTIONS.includes(args.provider as Subscription) ||
    (args.until !== null && (typeof args.until !== 'string' || Number.isNaN(Date.parse(args.until))))
  )
    throw new Error('queue.go_on takes queue, provider and until.');
  return args as unknown as GoOnAction;
}
