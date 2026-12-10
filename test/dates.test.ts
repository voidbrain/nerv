// F-166-T15 (owner 2026-12-05: "format dates (everywhere)"): one date formatter for all of NERV. A date reads
// "25 Nov" / "25 nov", with the year only when it is not this year; an optional relative phrase; the full date and
// time for hover and screen readers. A test fails on a new raw date call in a web template.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { dayLabel, formatDate } from '../src/dates.ts';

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
