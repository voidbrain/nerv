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
  /** "14:30" ("14:30:05" when seconds are asked for) when the value has a time, else empty. */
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

/**
 * F-185-T35, review of #1991: the instant of a local wall-clock time, `minutes` after midnight on the local day `day`
 * (YYYY-MM-DD) in `timeZone`, so a DST change between now and then moves no hour.
 */
export function localInstant(day: string, minutes: number, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const wanted = Date.UTC(y, m - 1, d) + minutes * 60_000;
  const format = dateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(format.formatToParts(new Date(guess)).map((x) => [x.type, Number(x.value)]));
    guess += wanted - Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
  }
  return new Date(guess);
}

const LOCALE: Record<DateLanguage, string> = { en: 'en-GB', it: 'it-IT' };
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const WORDS: Record<
  DateLanguage,
  { today: string; tomorrow: string; ahead: (n: number) => string; late: (n: number) => string }
> = {
  en: {
    today: 'today',
    tomorrow: 'tomorrow',
    ahead: (n) => `in ${n} ${n === 1 ? 'day' : 'days'}`,
    late: (n) => `${n} ${n === 1 ? 'day' : 'days'} late`,
  },
  it: {
    today: 'oggi',
    tomorrow: 'domani',
    ahead: (n) => `fra ${n} ${n === 1 ? 'giorno' : 'giorni'}`,
    late: (n) => `${n} ${n === 1 ? 'giorno' : 'giorni'} di ritardo`,
  },
};

/** The calendar day of an instant in a time zone, as days since 1970. */
export function dayNumber(at: Date, timeZone: string | undefined): number {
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
  options: { now?: Date; timeZone?: string; relative?: boolean; seconds?: boolean } = {},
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
    : dateTimeFormat(locale, {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        ...(options.seconds ? { second: '2-digit' } : {}),
        hour12: false,
      }).format(at);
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

/** F-268-T08: a time after "at": today's as its clock ("13:00"), another day's with the day ("00:30 on 9 Jan"). */
export function clockWhen(at: string, language: DateLanguage, options: { now: Date; timeZone?: string }): string {
  const { short, time } = formatDate(at, language, options);
  if (short === formatDate(options.now.toISOString(), language, options).short) return time;
  return `${time} ${language === 'it' ? 'del' : 'on'} ${short}`;
}

/**
 * F-181-T38 (the approved mock's Run panel): a time as "today 22:30" or "tomorrow 01:00", a later day as its date
 * ("10 Dec 07:00").
 */
export function nearWhen(at: number, now: number, language: DateLanguage, options: { timeZone?: string } = {}): string {
  const d = formatDate(new Date(at).toISOString(), language, { now: new Date(now), timeZone: options.timeZone });
  const days = dayNumber(new Date(at), options.timeZone) - dayNumber(new Date(now), options.timeZone);
  const day = days === 0 ? WORDS[language].today : days === 1 ? WORDS[language].tomorrow : d.short;
  return `${day} ${d.time}`;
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

const COARSE_WORDS: Record<
  DateLanguage,
  { part: readonly [string, string, string]; quarter: (q: number, y: number) => string; days: (n: number) => string }
> = {
  en: { part: ['early', 'mid', 'late'], quarter: (q, y) => `Q${q} ${y}`, days: (n) => `${n} days` },
  it: { part: ['inizio', 'metà', 'fine'], quarter: (q, y) => `T${q} ${y}`, days: (n) => `${n} giorni` },
};

/** A calendar day (days since 1970) at a precision: 0 the day, 1 the part of the month, 2 the month, 3 the quarter. */
function coarseDay(day: number, precision: number, language: DateLanguage): string {
  const at = new Date(day * 86_400_000);
  const iso = at.toISOString().slice(0, 10);
  if (precision === 0) return dayLabel(iso, language);
  const words = COARSE_WORDS[language];
  if (precision === 1) {
    const d = at.getUTCDate();
    const month = dateTimeFormat(LOCALE[language], { timeZone: 'UTC', month: 'short' }).format(at);
    return `${words.part[d <= 10 ? 0 : d <= 20 ? 1 : 2]} ${month}`;
  }
  if (precision === 2) return dateTimeFormat(LOCALE[language], { timeZone: 'UTC', month: 'long' }).format(at);
  return words.quarter(Math.floor(at.getUTCMonth() / 3) + 1, at.getUTCFullYear());
}

/**
 * F-166-T39 (owner 2026-12-10, "the more you go, the less precise"): a forecast day said less precisely the farther
 * it is: within the week the day ("Fri 12 Dec"), within four weeks the part of the month ("late Dec"), within about
 * three months the month ("January"), further the quarter ("Q1 2032"); a low–high range in the coarser of its two
 * precisions ("late Dec – early Jan"), one value when both read the same. `full` holds the whole dates and the range
 * in days, for the tooltip and screen readers.
 */
export function coarseWhen(
  low: number,
  high: number,
  now: number,
  language: DateLanguage,
  options: { timeZone?: string } = {},
): { short: string; full: string } {
  const today = dayNumber(new Date(now), options.timeZone);
  const from = dayNumber(new Date(low), options.timeZone);
  const to = dayNumber(new Date(high), options.timeZone);
  const precisionOf = (day: number) => {
    const away = day - today;
    return away < 7 ? 0 : away < 28 ? 1 : away < 91 ? 2 : 3;
  };
  const precision = Math.max(precisionOf(from), precisionOf(to));
  const a = coarseDay(from, precision, language);
  const b = coarseDay(to, precision, language);
  const fullOf = (day: number) =>
    formatDate(new Date(day * 86_400_000).toISOString().slice(0, 10), language, { now: new Date(now) }).full;
  return {
    short: a === b ? a : `${a} – ${b}`,
    full:
      from === to ? fullOf(from) : `${fullOf(from)} – ${fullOf(to)} (${COARSE_WORDS[language].days(to - from + 1)})`,
  };
}

/** B-439-T02: the time left to a reset as herdr shows it, two units at most: "5d 14h", "2h 30m", "12m". Here, not in usage-allowance.ts, so the web bundle needs no node:fs. */
export function timeLeft(resetsAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((Date.parse(resetsAt) - now) / 60000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d) return `${d}d ${h}h`;
  return h ? `${h}h ${minutes % 60}m` : `${minutes}m`;
}
