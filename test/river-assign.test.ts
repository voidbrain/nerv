// F-181-T15: the river's Unplanned zone and Assign to…: the owner's steps with no kept session, the next sessions a
// step can go to, and where a drop on a slot places it. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Forecast, ForecastItem } from '../src/forecast.ts';
import { assignSlots, nightChoices, nightStart, slotPlace, unplannedSteps } from '../src/river-assign.ts';

const item = (id: string, lane: 'agent' | 'owner', over: Partial<ForecastItem> = {}): ForecastItem => ({
  id,
  title: id,
  area: 'core',
  areaRank: null,
  pinned: false,
  lane,
  queue: lane === 'owner' ? 0 : 1,
  start: 0,
  end: 0,
  endHigh: 0,
  atLeast: false,
  critical: false,
  ...over,
});

const f: Forecast = {
  items: [item('a:T1', 'agent'), item('a:T2', 'owner'), item('a:T3', 'owner'), item('a:T4', 'owner')],
  sessions: [
    { day: '2026-01-04', items: ['a:T4'], minutes: 15, confirmed: false },
    { day: '2026-01-05', items: ['a:T2'], minutes: 15, confirmed: true },
    { day: '2026-01-06', time: '09:00', items: ['a:T3'], minutes: 15, confirmed: false },
  ],
  nights: [
    {
      day: '2026-01-05',
      queue: 3,
      model: 'default',
      from: '23:00',
      to: '05:00',
      items: ['a:T1'],
      drafts: [],
      hours: 1,
      of: 6,
    },
  ],
  last: null,
};

test('Unplanned lists the owner steps with no kept session, in forecast order', () => {
  assert.deepEqual(unplannedSteps(f, { 'a:T2': '2026-01-05' }), ['a:T3', 'a:T4']);
  assert.deepEqual(unplannedSteps(f, {}), ['a:T2', 'a:T3', 'a:T4']);
});

test('Assign to… offers the sessions from today on, each with its day and time', () => {
  assert.deepEqual(assignSlots(f, '2026-01-05'), [
    { id: 'session-2026-01-05', day: '2026-01-05' },
    { id: 'session-2026-01-06T09:00', day: '2026-01-06', time: '09:00' },
  ]);
  assert.equal(assignSlots(f, '2026-01-01', 1).length, 1, 'at most the given number');
});

test('a drop on a session places the step at its day and time; a night or an unknown slot places nothing', () => {
  assert.deepEqual(slotPlace(f, 'session-2026-01-06T09:00'), {
    id: 'session-2026-01-06T09:00',
    day: '2026-01-06',
    time: '09:00',
  });
  assert.equal(slotPlace(f, 'night-2026-01-05'), null);
  assert.equal(slotPlace(f, 'session-2030-01-01'), null);
});

// F-170-T15 (owner 2026-12-13): Run at night puts an agent step in a night queue's draft; Not at night takes it out; a
// step in a confirmed night batch is frozen.
test('Run at night offers each night queue; a drafted step offers Not at night; a confirmed one nothing', () => {
  const q = { runner: 'claude' as const, model: 'default', from: '23:00', to: '05:00' };
  const nights = [
    { ...q, queue: 3, steps: ['a:T8'], draft: ['a:T9'] },
    { ...q, queue: 4, steps: [], draft: [] },
  ];
  assert.deepEqual(nightChoices(nights, 'a:T1'), [
    { queue: 3, add: true },
    { queue: 4, add: true },
  ]);
  assert.deepEqual(nightChoices(nights, 'a:T9'), [{ queue: 3, add: false }]);
  assert.deepEqual(nightChoices(nights, 'a:T8'), []);
  assert.deepEqual(nightChoices([], 'a:T1'), []);
});

test('a step at night says when it starts there', () => {
  const at = { ...f, items: [{ ...item('a:T1', 'agent'), night: true, start: 42 }, item('a:T2', 'owner')] };
  assert.equal(nightStart(at, 'a:T1'), 42);
  assert.equal(nightStart(at, 'a:T2'), null);
});
