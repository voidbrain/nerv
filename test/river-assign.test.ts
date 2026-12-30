// F-181-T15: the river's Unplanned zone and Assign to…: the owner's steps with no kept session, the next sessions a
// step can go to, and where a drop on a slot places it. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Forecast, ForecastItem } from '../src/forecast.ts';
import { assignNights, assignSlots, nightRunSteps, slotPlace, unplannedSteps } from '../src/river-assign.ts';

const item = (id: string, lane: 'agent' | 'owner', over: Partial<ForecastItem> = {}): ForecastItem => ({
  id,
  title: id,
  area: 'core',
  areaRank: null,
  pinned: false,
  lane,
  queue: lane === 'owner' ? 0 : 1,
  start: 0,
  workEnd: 0,
  workEndHigh: 0,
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
      queue: 3,
      day: '2026-01-05',
      start: 0,
      from: '23:00',
      to: '05:00',
      length: 6,
      model: 'default',
      items: ['a:T1'],
      drafts: [],
      hours: 1,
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
  assert.equal(slotPlace(f, 'night-3-2026-01-05'), null);
  assert.equal(slotPlace(f, 'session-2030-01-01'), null);
});

test('Unplanned also lists the night-run steps in no night, none that a batch holds', () => {
  const night: Forecast = {
    ...f,
    items: [...f.items, item('a:T5', 'agent'), item('a:T6', 'agent', { night: 3 }), item('a:T7', 'agent')],
  };
  const nodes = ['a:T5', 'a:T6', 'a:T7'].map((id) => ({ id, category: 'night-run' as const }));
  const held = [{ steps: [{ step: 'a:T7', state: 'todo' }] }, { steps: [{ step: 'a:T5', state: 'released' }] }];
  const nightRun = nightRunSteps([...nodes, { id: 'a:T1', category: 'code' as const }], held);
  assert.deepEqual([...nightRun], ['a:T5', 'a:T6']);
  assert.deepEqual(unplannedSteps(night, { 'a:T2': '2026-01-05' }, nightRun), ['a:T3', 'a:T4', 'a:T5']);
});

test('Assign to… offers each night queue’s first night with room for the step', () => {
  const at = (day: number, hour: number) => new Date(2026, 0, day, hour).getTime();
  const plan = { queue: 3, runner: 'claude' as const, model: 'default', from: '23:00', to: '05:00', batch: null };
  const plans = [
    { ...plan, drafts: ['a:T1'] },
    { ...plan, queue: 4, drafts: [] },
  ];
  const full: Forecast = { ...f, nights: [{ ...f.nights[0]!, start: at(5, 23), hours: 5 }] };
  assert.deepEqual(assignNights(full, plans, 2, at(5, 12)), [
    { id: 'night-3-2026-01-06', queue: 3, day: '2026-01-06', time: '23:00' },
    { id: 'night-4-2026-01-05', queue: 4, day: '2026-01-05', time: '23:00' },
  ]);
  assert.equal(assignNights(full, plans, 1, at(5, 12))[0]!.day, '2026-01-05', 'an hour still fits');
  assert.deepEqual(assignNights(full, [], 1, at(5, 12)), []);
});
