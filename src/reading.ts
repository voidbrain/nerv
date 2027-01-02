/**
 * F-256-T53: the one form of a reading. It carries its value, where it was read (`source`), when (`at`) and of which
 * computer, project or base it is. One older than its limit is `old`; one that was not read is `not-read`, its own state:
 * never 0, never green. Plain code, no framework.
 */
export type Observed<T> =
  | { state: 'read'; value: T; source: string; base: string; at: string }
  | { state: 'old'; value: T; source: string; base: string; at: string; limitMs: number }
  | { state: 'not-read'; why: string; source: string; base: string; at?: string };

export interface ObserveFrom {
  source: string;
  base: string;
  at: string | undefined;
  limitMs: number;
}

export function notObserved(why: string, from: { source: string; base: string; at?: string }): Observed<never> {
  return { state: 'not-read', why, source: from.source, base: from.base, ...(from.at ? { at: from.at } : {}) };
}

/** A value with the time it was read: `old` when older than the limit; `not-read` when the value or the time is missing. */
export function observe<T>(value: T | null | undefined, from: ObserveFrom, now: Date): Observed<T> {
  const { source, base, at, limitMs } = from;
  if (value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value)))
    return notObserved('no value was read', { source, base, at });
  const time = at === undefined ? Number.NaN : Date.parse(at);
  if (Number.isNaN(time) || !at) return notObserved('the time of the reading is not known', { source, base });
  if (now.getTime() - time > limitMs) return { state: 'old', value, source, base, at, limitMs };
  return { state: 'read', value, source, base, at };
}

/** A note of a base (its load, its free disk) older than this says nothing about now. */
const NOTE_LIMIT_MS = 15 * 60_000;

/** The free bytes of a base's disk from its newest note: its own state when old or not read. */
export function diskOf(
  last: { at: string; free: number | null } | undefined,
  base: string,
  now: Date,
): Observed<number> {
  const source = 'free disk space';
  if (!last) return notObserved('no note of it exists', { source, base });
  return observe(last.free, { source, base, at: last.at, limitMs: NOTE_LIMIT_MS }, now);
}

/** The load of a base from its newest note: its own state when old or not read. */
export function loadOf(last: { at: string; load: number } | undefined, base: string, now: Date): Observed<number> {
  const source = 'load';
  if (!last) return notObserved('no note of it exists', { source, base });
  return observe(last.load, { source, base, at: last.at, limitMs: NOTE_LIMIT_MS }, now);
}

/** The line of a reading that was not read, of which base it is: for the backups and the restore drill of a base. */
export function unreadOf(source: string, base: string, why: string): string {
  return sayObserved(notObserved(why, { source, base }));
}

/** One line for a person: what it is of, and when or why not. */
export function sayObserved(r: Observed<unknown>): string {
  const of = `${r.source} of ${r.base}`;
  if (r.state === 'not-read') return `The ${of} was not read: ${r.why}.`;
  if (r.state === 'old') return `The ${of} is older than ${Math.round(r.limitMs / 60_000)} minutes: read at ${r.at}.`;
  return `The ${of}, read at ${r.at}.`;
}
