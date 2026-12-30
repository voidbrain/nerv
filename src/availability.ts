/**
 * F-186-T02 (the owner's choices in F-186-T01): when the owner has no evening session. A day off (an evening off: the
 * sessions are evenings) is marked on the calendar or comes from a weekly pattern, and one day can be made available
 * again; Italian public holidays are shown but are not days off unless the owner marks them so; the owner can mark any
 * day a holiday and unmark one; weekends have sessions like weekdays; an evening the owner emptied stays empty until
 * they add something back. Plain TypeScript, no I/O.
 */
import type { DateLanguage } from './dates.ts';
import type { ForecastSettings } from './forecast.ts';

type Availability = Pick<ForecastSettings, 'off' | 'weeklyOff' | 'holidays' | 'emptied'>;

const weekday = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The day is off: the owner marked it, or the weekly pattern says so and the owner did not make it available. */
export function dayOff(s: Availability, day: string): boolean {
  return s.off?.[day] ?? (s.weeklyOff ?? []).includes(weekday(day));
}

/** The forecast may propose an owner session on the day: not off, and not an evening the owner emptied. */
export function sessionAllowed(s: Availability, day: string): boolean {
  return !dayOff(s, day) && !(s.emptied ?? []).includes(day);
}

const NAMES: Record<string, Record<DateLanguage, string>> = {
  '01-01': { en: "New Year's Day", it: 'Capodanno' },
  '01-06': { en: 'Epiphany', it: 'Epifania' },
  easter: { en: 'Easter', it: 'Pasqua' },
  easterMonday: { en: 'Easter Monday', it: "Lunedì dell'Angelo" },
  '04-25': { en: 'Liberation Day', it: 'Festa della Liberazione' },
  '05-01': { en: 'Labour Day', it: 'Festa del lavoro' },
  '06-02': { en: 'Republic Day', it: 'Festa della Repubblica' },
  '08-15': { en: 'Assumption Day', it: 'Ferragosto' },
  '11-01': { en: "All Saints' Day", it: 'Ognissanti' },
  '12-08': { en: 'Immaculate Conception', it: 'Immacolata Concezione' },
  '12-25': { en: 'Christmas', it: 'Natale' },
  '12-26': { en: "St Stephen's Day", it: 'Santo Stefano' },
};

/** Easter Sunday (Gregorian calendar, the anonymous algorithm), as UTC midnight. */
function easter(year: number): number {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
}

/** Italy's public holidays of a year, by date, with their names. */
export function italianHolidays(year: number, language: DateLanguage): { date: string; label: string }[] {
  const sunday = easter(year);
  const out = Object.entries(NAMES).map(([key, name]) => ({
    date: key === 'easter' ? iso(sunday) : key === 'easterMonday' ? iso(sunday + 86_400_000) : `${year}-${key}`,
    label: name[language],
  }));
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

function publicHoliday(day: string, language: DateLanguage): string | null {
  return italianHolidays(Number(day.slice(0, 4)), language).find((h) => h.date === day)?.label ?? null;
}

/** The calendar's marks from `from` to `to` (YYYY-MM-DD, both included): each day off, then each holiday. */
export function calendarMarks(
  s: Availability,
  from: string,
  to: string,
  language: DateLanguage,
): { date: string; kind: 'off' | 'holiday'; label?: string }[] {
  const out: { date: string; kind: 'off' | 'holiday'; label?: string }[] = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86_400_000) {
    const day = iso(t);
    if (dayOff(s, day)) out.push({ date: day, kind: 'off' });
    const name = publicHoliday(day, language);
    if (s.holidays?.[day] ?? name !== null) out.push({ date: day, kind: 'holiday', ...(name ? { label: name } : {}) });
  }
  return out;
}

/** A day's mark toggled on the calendar: a day off on or off, a holiday marked or unmarked; only the change is kept. */
export function withDayToggled(
  s: Availability,
  day: string,
  kind: 'off' | 'holiday',
): Pick<ForecastSettings, 'off' | 'holidays'> {
  if (kind === 'off') {
    const off = { ...(s.off ?? {}) };
    const want = !dayOff(s, day);
    if (want === (s.weeklyOff ?? []).includes(weekday(day))) delete off[day];
    else off[day] = want;
    return { off };
  }
  const holidays = { ...(s.holidays ?? {}) };
  const isPublic = publicHoliday(day, 'en') !== null;
  const want = !(s.holidays?.[day] ?? isPublic);
  if (want === isPublic) delete holidays[day];
  else holidays[day] = want;
  return { holidays };
}

/** F-170-T30: a session's start and end (HH:MM) from its start and its minutes. */
export function sessionTime(start: string, minutes: number): { start: string; end: string } {
  const [h, m] = start.split(':').map(Number);
  const end = (h! * 60 + m! + minutes) % 1440;
  const pad = (n: number) => String(n).padStart(2, '0');
  return { start, end: `${pad(Math.floor(end / 60))}:${pad(end % 60)}` };
}
