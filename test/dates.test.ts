// F-166-T15 (owner 2026-12-05: "format dates (everywhere)"): one date formatter for all of NERV. A date reads
// "25 Nov" / "25 nov", with the year only when it is not this year; an optional relative phrase; the full date and
// time for hover and screen readers. A test fails on a new raw date call in a web template.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { cardWhen, coarseWhen, dayLabel, formatDate, nearWhen, startWhen } from '../src/dates.ts';

const now = new Date('2026-12-05T10:00:00Z');
const tz = 'Europe/Rome';

it('reads a day this year without the year, in English and Italian', () => {
  assert.equal(formatDate('2026-11-25', 'en', { now, timeZone: tz }).short, '25 Nov');
  assert.equal(formatDate('2026-11-25', 'it', { now, timeZone: tz }).short, '25 nov');
});

it('adds the year when the day is not this year', () => {
  assert.equal(formatDate('2025-11-25', 'en', { now, timeZone: tz }).short, '25 Nov 2025');
  assert.equal(formatDate('2027-01-03', 'it', { now, timeZone: tz }).short, '3 gen 2027');
});

it('reads a date and time in the given time zone, with the time apart', () => {
  const d = formatDate('2026-12-01T23:30:00Z', 'en', { now, timeZone: tz });
  assert.equal(d.short, '2 Dec');
  assert.equal(d.time, '00:30');
  assert.match(d.full, /Wednesday,? 2 December 2026.*00:30/);
  assert.match(
    formatDate('2026-12-01T23:30:00Z', 'it', { now, timeZone: tz }).full,
    /mercoledì 2 dicembre 2026.*00:30/,
  );
});

it('gives a day alone its full date without a time, and no time apart', () => {
  const d = formatDate('2026-11-25', 'en', { now, timeZone: tz });
  assert.match(d.full, /^Wednesday,? 25 November 2026$/);
  assert.equal(d.time, '');
});

it('says how far a day is: today, in N days, N days late', () => {
  const rel = (v: string, lang: 'en' | 'it') => formatDate(v, lang, { now, timeZone: tz, relative: true }).relative;
  assert.equal(rel('2026-12-05', 'en'), 'today');
  assert.equal(rel('2026-12-05', 'it'), 'oggi');
  assert.equal(rel('2026-12-10', 'en'), 'in 5 days');
  assert.equal(rel('2026-12-10', 'it'), 'fra 5 giorni');
  assert.equal(rel('2026-12-06', 'en'), 'in 1 day');
  assert.equal(rel('2026-12-06', 'it'), 'fra 1 giorno');
  assert.equal(rel('2026-12-02', 'en'), '3 days late');
  assert.equal(rel('2026-12-02', 'it'), '3 giorni di ritardo');
  assert.equal(rel('2026-12-04', 'en'), '1 day late');
  assert.equal(rel('2026-12-04', 'it'), '1 giorno di ritardo');
  assert.equal(formatDate('2026-12-10', 'en', { now, timeZone: tz }).relative, '', 'no phrase unless asked');
});

it('shows a value it cannot read as it is', () => {
  const d = formatDate('soon', 'en', { now, timeZone: tz, relative: true });
  assert.deepEqual(d, { short: 'soon', full: 'soon', time: '', relative: '' });
});

it('no web template formats a date by itself: every date goes through src/dates.ts', () => {
  const raw = /toLocaleDateString|toLocaleTimeString|Intl\.DateTimeFormat|new Date\([^)]*\)\.toLocaleString/;
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
    );
  const found = walk('web/src').filter((f) => raw.test(readFileSync(f, 'utf8')));
  assert.deepEqual(found, [], 'use formatDate from src/dates.ts');
});

// F-181-T05: a river day's line: its weekday, day and month.
it('names a day with its weekday, in English and Italian', () => {
  assert.equal(dayLabel('2026-12-10', 'en'), 'Thu 10 Dec');
  assert.equal(dayLabel('2026-12-10', 'it'), 'gio 10 dic');
});

// F-170-T23: a step's forecast start, sharper as it comes closer. Fixed clock: Wednesday 10 Dec 2031, 10:00 in Rome.
const at = (iso: string) => new Date(iso).getTime();
const wed = at('2031-12-10T09:00:00Z');
const start = (iso: string, language: 'en' | 'it' = 'en') => startWhen(at(iso), wed, language, { timeZone: tz }).short;

it('F-170-T23: running, now and within the hour', () => {
  assert.equal(startWhen(wed, wed, 'en', { timeZone: tz, running: true }).short, 'running');
  assert.equal(startWhen(wed, wed, 'it', { timeZone: tz, running: true }).short, 'in corso');
  assert.equal(start('2031-12-10T08:00:00Z'), 'starts now', 'a start already past');
  assert.equal(start('2031-12-10T09:00:00Z'), 'starts now');
  assert.equal(start('2031-12-10T09:59:00Z'), 'starts within the hour');
  assert.equal(start('2031-12-10T09:59:00Z', 'it'), 'parte entro un’ora');
});

it('F-170-T23: today and tomorrow in words, by the part of the day', () => {
  assert.equal(start('2031-12-10T10:00:00Z'), 'starts this morning', '11:00 is still morning');
  assert.equal(start('2031-12-10T11:00:00Z'), 'starts this afternoon', '12:00 starts the afternoon');
  assert.equal(start('2031-12-10T17:00:00Z'), 'starts this evening', '18:00 starts the evening');
  assert.equal(start('2031-12-10T22:00:00Z'), 'starts tonight', '23:00 starts the night');
  assert.equal(start('2031-12-10T17:00:00Z', 'it'), 'parte stasera');
  assert.equal(start('2031-12-11T05:00:00Z'), 'starts tomorrow morning', '06:00 starts the morning');
  assert.equal(start('2031-12-11T04:59:00Z'), 'starts tomorrow night', 'before 06:00 is still night');
  assert.equal(start('2031-12-11T17:00:00Z', 'it'), 'parte domani sera');
});

it('F-170-T23: within the week the day and its part; a week or more away the day alone', () => {
  assert.equal(start('2031-12-12T18:00:00Z'), 'starts ≈ Fri 12 Dec evening');
  assert.equal(start('2031-12-12T08:00:00Z', 'it'), 'parte ≈ ven 12 dic mattina');
  assert.equal(start('2031-12-16T12:00:00Z'), 'starts ≈ Tue 16 Dec afternoon', 'six days away');
  assert.equal(start('2031-12-17T12:00:00Z'), 'starts ≈ 17 Dec', 'seven days away');
  assert.equal(start('2031-12-17T12:00:00Z', 'it'), 'parte ≈ 17 dic');
});

it('F-170-T23: the full date and time for the tooltip and screen readers', () => {
  assert.match(
    startWhen(at('2031-12-17T12:00:00Z'), wed, 'en', { timeZone: tz }).full,
    /^Starts Wednesday,? 17 December 2031.*13:00$/,
  );
  assert.match(
    startWhen(at('2031-12-17T12:00:00Z'), wed, 'it', { timeZone: tz }).full,
    /^Parte mercoledì 17 dicembre 2031.*13:00$/,
  );
  assert.equal(startWhen(wed, wed, 'en', { timeZone: tz, running: true }).full, 'Running now');
  assert.equal(startWhen(wed, wed, 'it', { timeZone: tz }).full, 'Può partire ora');
});

it('B-315: formatting the same kind of date again builds no new Intl.DateTimeFormat', () => {
  const real = Intl.DateTimeFormat;
  let built = 0;
  const counting = new Proxy(real, {
    construct(target, args) {
      built++;
      return Reflect.construct(target, args);
    },
  });
  const now = Date.UTC(2026, 11, 11, 9, 0);
  const run = () => {
    formatDate('2026-12-15T18:30:00Z', 'en', { now: new Date(now), timeZone: 'Europe/Rome', relative: true });
    formatDate('2026-12-15', 'it', { now: new Date(now) });
    startWhen(now + 3 * 86_400_000, now, 'en', { timeZone: 'Europe/Rome' });
    startWhen(now + 20 * 86_400_000, now, 'it', { timeZone: 'Europe/Rome' });
  };
  Intl.DateTimeFormat = counting;
  try {
    run();
    built = 0;
    run();
  } finally {
    Intl.DateTimeFormat = real;
  }
  assert.equal(built, 0, 'each formatter is built once and reused (the Graph formats a date for every card)');
});

// F-166-T39 (owner 2026-12-10, "the more you go, the less precise"): an area's forecast start and end said less
// precisely the farther away: the day within the week, the part of the month within four weeks, then the month, then
// the quarter; a range in the coarser of its two precisions. Same fixed clock: Wednesday 10 Dec 2031 in Rome.
const coarse = (low: string, high = low, language: 'en' | 'it' = 'en') =>
  coarseWhen(at(low), at(high), wed, language, { timeZone: tz }).short;

it('F-166-T39: the day within the week, the part of the month within four weeks', () => {
  assert.equal(coarse('2031-12-10T15:00:00Z'), 'Wed 10 Dec', 'today');
  assert.equal(coarse('2031-12-16T15:00:00Z'), 'Tue 16 Dec', 'six days away');
  assert.equal(coarse('2031-12-16T15:00:00Z', undefined, 'it'), 'mar 16 dic');
  assert.equal(coarse('2031-12-17T15:00:00Z'), 'mid Dec', 'seven days away: days 11 to 20 are mid');
  assert.equal(coarse('2031-12-21T15:00:00Z'), 'late Dec', 'from the 21st late');
  assert.equal(coarse('2031-12-21T15:00:00Z', undefined, 'it'), 'fine dic');
  assert.equal(coarse('2032-01-06T15:00:00Z'), 'early Jan', 'twenty-seven days away: days 1 to 10 are early');
  assert.equal(coarse('2032-01-06T15:00:00Z', undefined, 'it'), 'inizio gen');
  assert.equal(coarse('2031-12-17T15:00:00Z', undefined, 'it'), 'metà dic');
});

it('F-166-T39: the month within about three months, then the quarter', () => {
  assert.equal(coarse('2032-01-07T15:00:00Z'), 'January', 'twenty-eight days away');
  assert.equal(coarse('2032-01-07T15:00:00Z', undefined, 'it'), 'gennaio');
  assert.equal(coarse('2032-03-09T15:00:00Z'), 'March', 'ninety days away');
  assert.equal(coarse('2032-03-10T15:00:00Z'), 'Q1 2032', 'ninety-one days away');
  assert.equal(coarse('2032-03-10T15:00:00Z', undefined, 'it'), 'T1 2032');
  assert.equal(coarse('2032-07-01T15:00:00Z'), 'Q3 2032');
});

it('F-166-T39: a range in the coarser of its two precisions, one value when both read the same', () => {
  assert.equal(coarse('2031-12-12T15:00:00Z', '2031-12-15T15:00:00Z'), 'Fri 12 Dec – Mon 15 Dec');
  assert.equal(coarse('2031-12-12T15:00:00Z', '2031-12-22T15:00:00Z'), 'mid Dec – late Dec', 'the day turns coarse');
  assert.equal(coarse('2031-12-23T15:00:00Z', '2032-01-05T15:00:00Z', 'it'), 'fine dic – inizio gen');
  assert.equal(coarse('2031-12-17T15:00:00Z', '2031-12-19T15:00:00Z'), 'mid Dec', 'same part of the month');
  assert.equal(coarse('2032-01-20T15:00:00Z', '2032-04-02T15:00:00Z'), 'Q1 2032 – Q2 2032');
});

it('F-166-T39: the full dates and the range in days for the tooltip and screen readers', () => {
  assert.match(
    coarseWhen(at('2031-12-17T15:00:00Z'), at('2031-12-17T15:00:00Z'), wed, 'en', { timeZone: tz }).full,
    /^Wednesday,? 17 December 2031$/,
  );
  assert.match(
    coarseWhen(at('2031-12-17T15:00:00Z'), at('2031-12-20T15:00:00Z'), wed, 'en', { timeZone: tz }).full,
    /^Wednesday,? 17 December 2031 – Saturday,? 20 December 2031 \(4 days\)$/,
  );
  assert.match(
    coarseWhen(at('2031-12-17T15:00:00Z'), at('2031-12-20T15:00:00Z'), wed, 'it', { timeZone: tz }).full,
    /^mercoledì 17 dicembre 2031 – sabato 20 dicembre 2031 \(4 giorni\)$/,
  );
});

// F-181-T38 (the approved mock's Run panel, "Start 1 agent at tomorrow 01:00"): a time today or tomorrow says the day in
// words, a later one its date; always the 24 h time.
it('F-181-T38: nearWhen says today and tomorrow in words, a later day as its date', () => {
  const now = Date.UTC(2026, 11, 7, 10, 0);
  const at = (days: number, h: number, m = 0) => Date.UTC(2026, 11, 7 + days, h, m);
  const tz = { timeZone: 'UTC' };
  assert.equal(nearWhen(at(0, 22, 30), now, 'en', tz), 'today 22:30');
  assert.equal(nearWhen(at(1, 1), now, 'en', tz), 'tomorrow 01:00');
  assert.equal(nearWhen(at(3, 7), now, 'en', tz), '10 Dec 07:00');
  assert.equal(nearWhen(at(0, 22, 30), now, 'it', tz), 'oggi 22:30');
  assert.equal(nearWhen(at(1, 1), now, 'it', tz), 'domani 01:00');
  assert.equal(nearWhen(at(3, 7), now, 'it', tz), '10 dic 07:00');
});

// F-181-T45 (owner 2026-12-14, River cards against mock2-1440.png): "~00:00" in the mock; the day only when it is not
// today, and short: the weekday within a week, else the day and month.
it('F-181-T45: cardWhen is the time today, the weekday and time this week, the date later', () => {
  const now = Date.UTC(2026, 11, 7, 10, 0);
  const at = (days: number, h: number, m = 0) => Date.UTC(2026, 11, 7 + days, h, m);
  const tz = { timeZone: 'UTC' };
  assert.equal(cardWhen(at(0, 23, 30), now, 'en', tz), '23:30');
  assert.equal(cardWhen(at(1, 0), now, 'en', tz), 'Tue 00:00');
  assert.equal(cardWhen(at(6, 7), now, 'en', tz), 'Sun 07:00');
  assert.equal(cardWhen(at(7, 7), now, 'en', tz), '14 Dec 07:00');
  assert.equal(cardWhen(at(1, 0), now, 'it', tz), 'mar 00:00');
  assert.equal(cardWhen(at(7, 7), now, 'it', tz), '14 dic 07:00');
});
