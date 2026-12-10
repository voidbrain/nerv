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
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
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
  const short = new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(at);
  const time = dayOnly
    ? ''
    : new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  const full = new Intl.DateTimeFormat(locale, {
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
