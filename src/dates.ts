/**
 * F-166-T15 (owner 2026-12-05, "format dates (everywhere)"): the one date formatter of NERV. A day reads "25 Nov" /
 * "25 nov", with the year only when it is not this year; `relative` adds "today", "in 5 days" or "3 days late"; `full`
 * is the whole date (and time, when the value has one) for hover and screen readers. Plain TypeScript, no framework.
 */
export type DateLanguage = 'en' | 'it';

export interface FormattedDate {
  /** "25 Nov", or "25 Nov 2025" in another year. */
  short: string;
  /** "Wednesday 25 November 2026", with the time when the value has one. */
  full: string;
  /** "14:30" when the value has a time, else empty. */
  time: string;
  /** "today", "in 5 days", "3 days late" when asked for, else empty. */
  relative: string;
}

// B-177-T04: each new Intl.DateTimeFormat holds about 36 KB of ICU memory outside the V8 heap, and hot paths format
// several times a second, so one formatter per locale and options is kept and reused (a few time zones and languages).
const formatters = new Map<string, Intl.DateTimeFormat>();
export function dateTimeFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = locale + JSON.stringify(options);
  let formatter = formatters.get(key);
  if (!formatter) {
    if (formatters.size >= 256) formatters.clear();
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}

const LOCALE: Record<DateLanguage, string> = { en: 'en-GB', it: 'it-IT' };
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const WORDS: Record<DateLanguage, { today: string; ahead: (n: number) => string; late: (n: number) => string }> = {
  en: {
    today: 'today',
    ahead: (n) => `in ${n} ${n === 1 ? 'day' : 'days'}`,
    late: (n) => `${n} ${n === 1 ? 'day' : 'days'} late`,
  },
  it: {
    today: 'oggi',
    ahead: (n) => `fra ${n} ${n === 1 ? 'giorno' : 'giorni'}`,
    late: (n) => `${n} ${n === 1 ? 'giorno' : 'giorni'} di ritardo`,
  },
};

/** The calendar day of an instant in a time zone, as days since 1970. */
function dayNumber(at: Date, timeZone: string | undefined): number {
  const [y, m, d] = dateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(at)
    .split('-')
    .map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

/** Formats `value` (a day "2026-11-25" or an ISO instant) for `language`; a value it cannot read comes back as it is. */
export function formatDate(
  value: string,
  language: DateLanguage,
  options: { now?: Date; timeZone?: string; relative?: boolean } = {},
): FormattedDate {
  const now = options.now ?? new Date();
  const dayOnly = DAY_ONLY.exec(value);
  // A day alone is that calendar day wherever the reader is: formatted in UTC from UTC midnight.
  const at = dayOnly ? new Date(Date.UTC(+dayOnly[1], +dayOnly[2] - 1, +dayOnly[3])) : new Date(value);
  if (Number.isNaN(at.getTime())) return { short: value, full: value, time: '', relative: '' };
  const timeZone = dayOnly ? 'UTC' : options.timeZone;
  const locale = LOCALE[language];
  const day = dayOnly ? at.getTime() / 86_400_000 : dayNumber(at, timeZone);
  const today = dayNumber(now, options.timeZone);
  const sameYear = new Date(day * 86_400_000).getUTCFullYear() === new Date(today * 86_400_000).getUTCFullYear();
  const short = dateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
  const time = dayOnly
    ? ''
    : dateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  const full = dateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(dayOnly ? {} : { hour: '2-digit', minute: '2-digit', hour12: false }),
  }).format(at);
  let relative = '';
  if (options.relative) {
    const words = WORDS[language];
    const n = day - today;
    relative = n === 0 ? words.today : n > 0 ? words.ahead(n) : words.late(-n);
  }
  return { short, full, time, relative };
}

/** F-181-T05: a calendar day (YYYY-MM-DD) as its weekday, day and month: "Thu 10 Dec", "gio 10 dic". */
export function dayLabel(day: string, language: DateLanguage): string {
  const [y, m, d] = day.split('-').map(Number);
  return dateTimeFormat(LOCALE[language], { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
    .format(new Date(Date.UTC(y!, m! - 1, d!)))
    .replace(',', '');
}

/** B-351: a month (YYYY-MM or a day in it) as its short name and year: "Dec 2026", "dic 2026". */
export function monthLabel(month: string, language: DateLanguage): string {
  const [y, m] = month.split('-').map(Number);
  return dateTimeFormat(LOCALE[language], { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(
    new Date(Date.UTC(y!, m! - 1, 1)),
  );
}

/** F-170-T23: the parts of the day a forecast start names, by the hour they begin (local time). */
const PARTS = [
  { from: 23, part: 'night' },
  { from: 18, part: 'evening' },
  { from: 12, part: 'afternoon' },
  { from: 6, part: 'morning' },
  { from: 0, part: 'night' },
] as const;
type DayPart = (typeof PARTS)[number]['part'];

const START_WORDS: Record<
  DateLanguage,
  {
    running: string;
    runningFull: string;
    nowFull: string;
    now: string;
    hour: string;
    today: Record<DayPart, string>;
    tomorrow: Record<DayPart, string>;
    part: Record<DayPart, string>;
    about: string;
    full: string;
  }
> = {
  en: {
    running: 'running',
    runningFull: 'Running now',
    nowFull: 'Can start now',
    now: 'starts now',
    hour: 'starts within the hour',
    today: {
      morning: 'starts this morning',
      afternoon: 'starts this afternoon',
      evening: 'starts this evening',
      night: 'starts tonight',
    },
    tomorrow: {
      morning: 'starts tomorrow morning',
      afternoon: 'starts tomorrow afternoon',
      evening: 'starts tomorrow evening',
      night: 'starts tomorrow night',
    },
    part: { morning: 'morning', afternoon: 'afternoon', evening: 'evening', night: 'night' },
    about: 'starts ≈',
    full: 'Starts',
  },
  it: {
    running: 'in corso',
    runningFull: 'In corso ora',
    nowFull: 'Può partire ora',
    now: 'parte ora',
    hour: 'parte entro un’ora',
    today: {
      morning: 'parte stamattina',
      afternoon: 'parte oggi pomeriggio',
      evening: 'parte stasera',
      night: 'parte stanotte',
    },
    tomorrow: {
      morning: 'parte domani mattina',
      afternoon: 'parte domani pomeriggio',
      evening: 'parte domani sera',
      night: 'parte domani notte',
    },
    part: { morning: 'mattina', afternoon: 'pomeriggio', evening: 'sera', night: 'notte' },
    about: 'parte ≈',
    full: 'Parte',
  },
};

/**
 * F-170-T23 (owner 2026-12-10): a step's forecast start, sharper as it comes closer: a week or more away the day
 * ("starts ≈ 14 Dec"); within the week the day and its part ("starts ≈ Fri 12 Dec evening"); today or tomorrow in
 * words ("starts this evening", "starts tomorrow morning"); under an hour "starts within the hour"; a running step
 * "running". `full` is the whole date and time for the tooltip and screen readers.
 */
export function startWhen(
  start: number,
  now: number,
  language: DateLanguage,
  options: { timeZone?: string; running?: boolean } = {},
): { short: string; full: string } {
  const words = START_WORDS[language];
  if (options.running) return { short: words.running, full: words.runningFull };
  const at = new Date(start);
  const full = `${words.full} ${formatDate(at.toISOString(), language, { now: new Date(now), timeZone: options.timeZone }).full}`;
  if (start <= now) return { short: words.now, full: words.nowFull };
  if (start - now < 3_600_000) return { short: words.hour, full };
  const hour = Number(
    dateTimeFormat('en-GB', { timeZone: options.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(at),
  );
  const part = PARTS.find((p) => hour >= p.from)!.part;
  const days = dayNumber(at, options.timeZone) - dayNumber(new Date(now), options.timeZone);
  if (days === 0) return { short: words.today[part], full };
  if (days === 1) return { short: words.tomorrow[part], full };
  const local = dateTimeFormat('en-CA', {
    timeZone: options.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
  if (days < 7) return { short: `${words.about} ${dayLabel(local, language)} ${words.part[part]}`, full };
  return {
    short: `${words.about} ${formatDate(local, language, { now: new Date(now), timeZone: options.timeZone }).short}`,
    full,
  };
}
