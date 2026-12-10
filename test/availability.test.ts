// F-186-T02: the owner's days and evenings off, holidays and emptied evenings: stored with the forecast settings and
// used by the forecast. Invented steps only; a fixed clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendarMarks, dayOff, italianHolidays, withDayToggled } from '../src/availability.ts';
import { forecast } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const monday = new Date(2030, 0, 7, 9, 0).getTime(); // Monday 7 Jan 2030
const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1, samples: 0 };
const owner = (id: string, placement: number) =>
  ({
    id: 'alpha:' + id,
    repo: 'alpha',
    stepId: id,
    parent: null,
    kind: 'step',
    title: id,
    lane: 'owner',
    area: 'misc',
    areas: [],
    areaRank: null,
    pinned: false,
    placement,
    ownerKind: 'check',
    remainingHours: null,
    agentHours: 0,
    ownerHours: 0.5,
    estimate: null,
    estimateMissing: false,
    actualHours: null,
    state: 'available',
    dependsOn: [],
    unlocks: [],
    onCriticalPath: false,
  }) as unknown as WorkGraphNode;
const days = (settings: object, nodes = [owner('A', 1), owner('B', 2)]) =>
  forecast(nodes, { queues: 1, hoursPerDay: 8, ...settings }, flat, monday).sessions.map((s) => s.day);

test('F-186-T02: no owner session on a day off, an evening off every week, or an evening the owner emptied', () => {
  assert.deepEqual(days({}), ['2030-01-07', '2030-01-08'], 'one 30-minute session an evening');
  assert.deepEqual(days({ off: { '2030-01-07': true } }), ['2030-01-08', '2030-01-09']);
  assert.deepEqual(days({ weeklyOff: [2] }), ['2030-01-07', '2030-01-09'], 'Tuesdays off');
  assert.deepEqual(days({ emptied: ['2030-01-07'] }), ['2030-01-08', '2030-01-09'], 'emptied stays empty');
  assert.deepEqual(
    days({ weeklyOff: [1], off: { '2030-01-07': false } }),
    ['2030-01-07', '2030-01-08'],
    'one Monday on',
  );
  assert.deepEqual(
    days({ off: { '2030-01-07': true }, confirmed: { 'alpha:A': '2030-01-07' } }),
    ['2030-01-07', '2030-01-08'],
    'a session the owner kept stays where they put it',
  );
});

test('F-186-T02: weekends have sessions like weekdays; a public holiday is shown, never off by itself', () => {
  const saturday = forecast([owner('A', 1)], { queues: 1, hoursPerDay: 8 }, flat, new Date(2030, 0, 5, 9).getTime());
  assert.deepEqual(
    saturday.sessions.map((s) => s.day),
    ['2030-01-05'],
  );
  assert.equal(dayOff({}, '2030-01-06'), false, 'Epiphany is a holiday, not a day off');
});

test('F-186-T02: Italian public holidays, Easter Monday included', () => {
  const h = italianHolidays(2030, 'it');
  assert.equal(h.length, 12);
  assert.deepEqual(
    h.find((d) => d.date === '2030-04-22'),
    { date: '2030-04-22', label: "Lunedì dell'Angelo" },
  );
  assert.deepEqual(
    italianHolidays(2030, 'en').find((d) => d.date === '2030-12-25'),
    { date: '2030-12-25', label: 'Christmas' },
  );
});

test('F-186-T02: the calendar toggles a day off or a holiday both ways, and shows both as marks', () => {
  let s = withDayToggled({}, '2030-01-08', 'off');
  assert.deepEqual(s.off, { '2030-01-08': true });
  s = withDayToggled(s, '2030-01-08', 'off');
  assert.deepEqual(s.off, {}, 'toggled back on');
  s = withDayToggled({ weeklyOff: [3] }, '2030-01-09', 'off');
  assert.deepEqual(s.off, { '2030-01-09': false }, 'a Wednesday of the weekly pattern made available');
  s = withDayToggled({}, '2030-01-06', 'holiday');
  assert.deepEqual(s.holidays, { '2030-01-06': false }, 'a public holiday unmarked');
  s = withDayToggled({}, '2030-01-10', 'holiday');
  assert.deepEqual(s.holidays, { '2030-01-10': true }, 'any day marked a holiday');
  const marks = calendarMarks({ weeklyOff: [3], holidays: { '2030-01-10': true } }, '2030-01-05', '2030-01-11', 'en');
  assert.deepEqual(marks, [
    { date: '2030-01-06', kind: 'holiday', label: 'Epiphany' },
    { date: '2030-01-09', kind: 'off' },
    { date: '2030-01-10', kind: 'holiday' },
  ]);
});
