/**
 * F-268-T07 (owner 2026-12-23, "OK but i can override"): at 90% of a subscription's five-hour window nothing new starts
 * on it, until the window renews or the owner says Go on anyway for a queue. One number and one reading for the queues, and for
 * Misato's keeper jobs (F-192-T01). Plain TypeScript, no framework.
 */
// Types only: the page reads this file too, and usage-allowance.ts reads files.
import type { DatabaseSync } from 'node:sqlite';
import type { AGY_OTHERS, AllowanceSnapshot } from './usage-allowance.ts';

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
  /** B-439-T10: it is the account's only window, of 30 days, and not the five hours. */
  month?: true;
  /** F-272-T11: it is the week's 90%. */
  week?: true;
}
export type WindowUse =
  | { state: 'unread'; month?: undefined }
  | { state: 'free'; month?: true; week?: true }
  | ({ state: 'held' } & WindowHold);

type Windowed = { windowMinutes: number | null };
/** 28 to 31 days. */
export const isMonth = ({ windowMinutes: m }: Windowed): boolean => m !== null && m >= 40_320 && m <= 44_640;
const isSession = (w: Windowed): boolean => w.windowMinutes === WINDOW_MINUTES;
/**
 * The window that holds the queues: the five hours; B-439-T10: the month, of an account that has no other. Codex's
 * reading can hold other limits beside the account's own (`default:`), and those say nothing here; nor does a window
 * with no length.
 */
export function holdingWindow<T extends Windowed & { bucket: string }>(windows: readonly T[]): T | undefined {
  const own = windows.filter((w) => w.bucket.startsWith('default:'));
  const known = (own.length ? own : windows).filter((w) => w.windowMinutes !== null);
  return known.find(isSession) ?? (known.every(isMonth) ? known[0] : undefined);
}

/** B-439-T10: the limit that holds, in words: "Claude’s 5-hour limit", "limite di 30 giorni di Codex". */
type LimitKind = { month?: true | undefined; week?: true | undefined };
export const limitLength = (use: LimitKind | undefined, language: 'en' | 'it'): string =>
  use?.week
    ? language === 'it'
      ? 'settimanale'
      : 'weekly'
    : language === 'it'
      ? use?.month
        ? '30 giorni'
        : '5 ore'
      : use?.month
        ? '30-day'
        : '5-hour';
export const limitName = (provider: Subscription, use: LimitKind | undefined, language: 'en' | 'it'): string =>
  language === 'it'
    ? use?.week
      ? `limite settimanale di ${SUBSCRIPTION_NAME[provider]}`
      : `limite di ${limitLength(use, language)} di ${SUBSCRIPTION_NAME[provider]}`
    : `${SUBSCRIPTION_NAME[provider]}’s ${limitLength(use, language)} limit`;

/** A provider's window (`pick`) as last read; null: no reading, or one too old, from the future or without it. */
function lastWindow(
  provider: string,
  pick: (windows: AllowanceSnapshot['buckets']) => AllowanceSnapshot['buckets'][number] | undefined,
  snapshots: readonly AllowanceSnapshot[],
  now: number,
) {
  const last = snapshots.find((s) => s.provider === provider);
  const observed = Date.parse(last?.observedAt ?? '');
  if (!last || !(now - observed <= READ_WITHIN_MS && observed - now <= CLOCK_SLACK_MS)) return null;
  const window = pick(last.buckets);
  // A reading without that window says nothing of it.
  if (!window?.windowMinutes) return null;
  // The window ends at most its own length after the reading, whatever reset the reading names.
  const end = observed + window.windowMinutes * 60_000;
  const reset = Date.parse(window.resetsAt ?? '');
  const until = reset < end ? reset : end;
  return {
    percent: window.usedPercent,
    until: new Date(until).toISOString(),
    read: last.observedAt,
    renewed: until <= now,
    month: isMonth(window),
  };
}

const WEEK_MINUTES = 10_080;
/** F-272-T11: the week; Codex's own limit (`default:`) before another one in the same reading. */
const weekWindow = (windows: AllowanceSnapshot['buckets']) => {
  const own = windows.filter((w) => w.bucket.startsWith('default:'));
  return (own.length ? own : windows).find((w) => w.windowMinutes === WEEK_MINUTES);
};

/** F-192-T21: the reading names the week and no other window, one without its share included: the week is all there is. */
const weekAlone = (provider: string, snapshots: readonly AllowanceSnapshot[]): boolean => {
  const last = snapshots.find((s) => s.provider === provider);
  return !!last?.buckets.length && !last.unknown?.length && last.buckets.every((w) => w.windowMinutes === WEEK_MINUTES);
};

/**
 * The provider's windows that hold its queues at `now` (ms): the five hours or the month (`holdingWindow`), and from
 * F-272-T11 the week, at the same 90%. A window that renewed after its last reading is free. With both full the hold is
 * the week's: it ends later, so one Go on anyway lifts both. An account whose reading names the week alone is read by it.
 */
export function windowUse(provider: Subscription, snapshots: readonly AllowanceSnapshot[], now: number): WindowUse {
  const week = lastWindow(provider, weekWindow, snapshots, now);
  if (week && !week.renewed && week.percent >= WINDOW_HOLD_PERCENT) {
    const { renewed: _, month: __, ...hold } = week;
    return { state: 'held', ...hold, week: true };
  }
  if (week && weekAlone(provider, snapshots)) return { state: 'free', week: true };
  return shortWindowUse(provider, snapshots, now);
}

/** The five hours or the month alone: what holds the owner's own questions at 90% (`subscriptionHeld`), as the week does not. */
export function shortWindowUse(
  provider: Subscription,
  snapshots: readonly AllowanceSnapshot[],
  now: number,
): WindowUse {
  const last = lastWindow(provider, holdingWindow, snapshots, now);
  if (!last) return { state: 'unread' };
  const { renewed, month, ...hold } = last;
  const which = month ? { month: true as const } : {};
  return renewed || hold.percent < WINDOW_HOLD_PERCENT
    ? { state: 'free', ...which }
    : { state: 'held', ...hold, ...which };
}

const ofLength = (minutes: number) => (windows: AllowanceSnapshot['buckets']) =>
  windows.find((b) => b.windowMinutes === minutes);

/** F-272-T02: from here a session starts no new agent (docs/decisions/session-limits.md); it stops where the queues hold. */
const WINDOW_SLOW_PERCENT = 80;
/** The windows a session asks for, and the subscriptions, Antigravity's two groups of models apart (B-439-T09). */
export const SESSION_WINDOWS = [
  { window: 'five-hour', minutes: WINDOW_MINUTES, label: '5 hours' },
  { window: 'week', minutes: 10_080, label: 'week' },
] as const;
const SESSION_PROVIDERS = [
  { provider: 'claude', name: SUBSCRIPTION_NAME.claude },
  { provider: 'codex', name: SUBSCRIPTION_NAME.codex },
  { provider: 'antigravity', name: 'Antigravity (Gemini)' },
  { provider: 'antigravity-others' satisfies typeof AGY_OTHERS, name: 'Antigravity (Claude and GPT)' },
] as const;

/** F-272-T02: what a session may do now in one window of one subscription. */
export interface SessionLimit {
  provider: (typeof SESSION_PROVIDERS)[number]['provider'];
  window: (typeof SESSION_WINDOWS)[number]['window'];
  say: 'free' | 'slow' | 'stop' | 'unknown';
  /** The share used and the reset (ISO); null when unknown, or when the window has renewed since the reading. */
  percent: number | null;
  resetsAt: string | null;
  /** The reading's age; null with no reading, or one from the future. */
  ageMinutes: number | null;
}

/** F-272-T02: both windows of every subscription at `now` (ms). */
export function sessionLimits(snapshots: readonly AllowanceSnapshot[], now: number): SessionLimit[] {
  return SESSION_PROVIDERS.flatMap(({ provider }) => {
    const observed = Date.parse(snapshots.find((s) => s.provider === provider)?.observedAt ?? '');
    const ageMinutes = observed - now <= CLOCK_SLACK_MS ? Math.max(0, Math.floor((now - observed) / 60_000)) : null;
    return SESSION_WINDOWS.map(({ window, minutes }): SessionLimit => {
      const last = lastWindow(provider, ofLength(minutes), snapshots, now);
      const of = { provider, window, ageMinutes };
      if (!last || last.renewed) return { ...of, say: last ? 'free' : 'unknown', percent: null, resetsAt: null };
      const say = last.percent >= WINDOW_HOLD_PERCENT ? 'stop' : last.percent >= WINDOW_SLOW_PERCENT ? 'slow' : 'free';
      return { ...of, say, percent: last.percent, resetsAt: last.until };
    });
  });
}

/** F-272-T05: the owner is told once, per subscription and week, when the week reaches 80%. */
export interface WeekNotice {
  /** The subscription and the week's end (a day), so a week that renews and fills again is a new one. */
  key: string;
  message: string;
}
const WEEK_WORDS = {
  en: (name: string, percent: number, day: string) =>
    `${name} has used ${percent}% of its weekly window. It renews on ${day}. At ${WINDOW_HOLD_PERCENT}% no queue starts a new job on it until it renews; a running job finishes. You can tell a queue to go on anyway.`,
  it: (name: string, percent: number, day: string) =>
    `${name} ha usato il ${percent}% della finestra settimanale. Si rinnova ${day}. Al ${WINDOW_HOLD_PERCENT}% nessuna coda avvia un nuovo job finché non si rinnova; quello in corso finisce. Puoi dire a una coda di andare avanti comunque.`,
};

/** F-272-T05: the subscriptions whose week is at 80% or more at `now` (ms); a reading that is unknown, old or without a reset says nothing. */
function weekNotices(
  snapshots: readonly AllowanceSnapshot[],
  now: number,
  language: 'en' | 'it',
  timeZone: string,
): WeekNotice[] {
  const minutes = SESSION_WINDOWS.find((w) => w.window === 'week')!.minutes;
  return SESSION_PROVIDERS.flatMap(({ provider, name }) => {
    const last = lastWindow(provider, ofLength(minutes), snapshots, now);
    // No reset named: the end is only a guess from the reading's date, and the notice needs the day.
    if (!last || last.renewed || last.percent < WINDOW_SLOW_PERCENT) return [];
    const end = Date.parse(last.until);
    if (end === Date.parse(last.read) + minutes * 60_000) return [];
    const day = new Intl.DateTimeFormat(language, { weekday: 'long', timeZone }).format(end);
    return [
      {
        // Later by the slack: two readings of a reset at midnight can lie on both sides of it.
        key: `${provider}:${new Date(end + CLOCK_SLACK_MS).toISOString().slice(0, 10)}`,
        message: WEEK_WORDS[language](name, Math.floor(last.percent), day),
      },
    ];
  });
}

/** F-272-T05: which weekly notices were said, kept in the database so a restart repeats none. */
export class WeekNotices {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS week_notices(week_key TEXT PRIMARY KEY, said TEXT NOT NULL)');
  }

  /** The notices not said yet, each marked said now; `unsay` takes a mark back when the inbox did not take the notice. */
  due(snapshots: readonly AllowanceSnapshot[], now: number, language: 'en' | 'it', timeZone: string): WeekNotice[] {
    const mark = this.db.prepare('INSERT OR IGNORE INTO week_notices(week_key, said) VALUES(?, ?)');
    return weekNotices(snapshots, now, language, timeZone).filter(
      (n) => Number(mark.run(n.key, new Date(now).toISOString()).changes) > 0,
    );
  }

  unsay(key: string): void {
    this.db.prepare('DELETE FROM week_notices WHERE week_key=?').run(key);
  }
}

const ageText = (minutes: number): string =>
  minutes < 120
    ? `${minutes} min`
    : minutes < 48 * 60
      ? `${Math.floor(minutes / 60)} h`
      : `${Math.floor(minutes / 1440)} days`;

/** F-272-T02: the reading as `nerv session-limit read` prints it: shares and times only. */
export function sessionLimitsText(limits: readonly SessionLimit[]): string {
  const lines = limits.map((l) => {
    const name = SESSION_PROVIDERS.find((p) => p.provider === l.provider)!.name;
    const window = SESSION_WINDOWS.find((w) => w.window === l.window)!.label;
    const facts = [
      // Rounded down: 89.96% has not reached 90%.
      ...(l.percent === null ? [] : [`${Math.floor(l.percent * 10) / 10}% used`]),
      ...(l.resetsAt ? [`renews ${l.resetsAt.slice(0, 16).replace('T', ' ')} UTC`] : []),
      ...(l.say === 'free' && l.percent === null ? ['renewed since the reading'] : []),
      l.ageMinutes === null ? 'no reading' : `read ${ageText(l.ageMinutes)} ago`,
    ];
    return `${name}, ${window}: ${l.say} (${facts.join(', ')})`;
  });
  return [
    ...lines,
    '',
    'free: go on. slow: start no new agent, let the running ones finish.',
    'stop: finish the step, save your work and pause; at the week, ask the owner.',
    'unknown: go on, and say so once.',
  ].join('\n');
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
  /** B-439-T10, F-272-T11: as in `WindowHold`. */
  month?: true;
  week?: true;
}

/** The inbox's line on a press: until `at`, or taken back (null). */
export const goOnWords = (queue: string, limit: string, at: string | null, language: 'en' | 'it'): string =>
  language === 'it'
    ? at
      ? `${queue} va avanti oltre il 90% del ${limit}, fino a ${at}, come hai chiesto.`
      : `${queue} si ferma di nuovo al 90% del ${limit}.`
    : at
      ? `${queue} goes on past 90% of ${limit} until ${at}, as you asked.`
      : `${queue} stops again at 90% of ${limit}.`;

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
