// F-170-T02: the forecast behind the Workshop's Timeline (docs/decisions/forecast.md, model B). Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, isoDay, measuredSpeed, SESSION_HOUR } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = new Date(2030, 0, 7, 9, 0).getTime();

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: 'alpha:' + id,
  repo: 'alpha',
  stepId: id,
  parent: null,
  kind: 'step',
  title: 'Step ' + id,
  lane: 'agent',
  runner: null,
  areas: [],
  area: 'misc',
  areaRank: null,
  pinned: false,
  block: null,
  placement: null,
  ownerKind: null,
  remainingHours: null,
  agentHours: 4,
  ownerHours: null,
  estimate: 4,
  estimateMissing: false,
  actualHours: null,
  status: 'planned',
  state: 'available',
  source: { repo: 'alpha', file: null, commit: null, url: null },
  slack: null,
  earliestStart: null,
  earliestStartAtLeast: false,
  implementedOn: null,
  closedOn: null,
  prs: [],
  onCriticalPath: false,
  dependsOn: [],
  unlocks: [],
  mustFollow: [],
  mustPrecede: [],
  ...over,
});

const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1.5, samples: 0 };

test('F-170-T02: steps follow the committed order; one queue runs them one after the other at its daily hours', () => {
  const nodes = [node('B', { placement: 2 }), node('A', { placement: 1 }), node('D', { state: 'done', placement: 0 })];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  assert.deepEqual(
    f.items.map((i) => i.id),
    ['alpha:A', 'alpha:B'],
    'done steps are left out; placement orders the rest',
  );
  const [a, b] = f.items;
  assert.equal(a!.start, now);
  assert.equal(a!.end, now + DAY / 2, '4 h at 8 h a day is half a day');
  assert.equal(a!.endHigh, now + (DAY / 2) * 1.5, 'the high end uses the 80th-percentile ratio');
  assert.equal(b!.start, a!.end);
  assert.equal(f.last, b!.endHigh);
});

test('F-170-T02: two queues run side by side; a step waits for its prerequisite on the other queue', () => {
  const nodes = [
    node('A', { placement: 1 }),
    node('B', { placement: 2 }),
    node('C', { placement: 3, dependsOn: ['alpha:B'] }),
  ];
  const f = forecast(nodes, { queues: 2, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  assert.equal(by['alpha:A']!.queue, 1);
  assert.equal(by['alpha:B']!.queue, 2);
  assert.equal(by['alpha:B']!.start, now, 'B starts at once on the second queue');
  assert.equal(by['alpha:C']!.start, by['alpha:B']!.end, 'C starts when B lands');
});

test("F-170-T02: the owner's steps go into 30-minute evening sessions; a step with no estimate makes what follows 'at least'", () => {
  const nodes = [
    node('O1', { placement: 1, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O2', { placement: 2, ownerKind: 'check', agentHours: 0, ownerHours: 0.25 }),
    node('O3', { placement: 3, ownerKind: 'decision', agentHours: 0, ownerHours: 0.25 }),
    node('U', { placement: 4, agentHours: null, estimate: null, estimateMissing: true }),
    node('V', { placement: 5 }),
  ];
  const f = forecast(nodes, { queues: 1, hoursPerDay: 8 }, flat, now);
  const by = Object.fromEntries(f.items.map((i) => [i.id, i]));
  const evening = new Date(2030, 0, 7, SESSION_HOUR).getTime();
  assert.equal(by['alpha:O1']!.lane, 'owner');
  assert.equal(by['alpha:O1']!.start, evening);
  assert.equal(by['alpha:O2']!.start, evening, 'two 15-minute checks share one session');
  assert.equal(by['alpha:O3']!.start, evening + DAY, 'a full session spills to the next evening');
  assert.equal(by['alpha:U']!.atLeast, true);
  assert.equal(by['alpha:V']!.atLeast, true, 'the next step on the same queue is at least as late');
  assert.equal(isoDay(evening), '2030-01-07');
});

test('F-170-T02: speed and ratios are measured from the graph, with a stated fallback', () => {
  const closed = (id: string, est: number, actual: number, daysAgo: number) =>
    node(id, {
      state: 'done',
      agentHours: est,
      estimate: est,
      actualHours: actual,
      closedOn: new Date(now - daysAgo * DAY).toISOString(),
    });
  assert.deepEqual(measuredSpeed([closed('A', 2, 2, 1)], now), {
    hoursPerDay: 0.1,
    medianRatio: 1,
    highRatio: 1.5,
    samples: 1,
  });
  const many = [1, 1, 1, 2, 2, 2, 3, 3, 4, 4].map((r, i) => closed('S' + i, 2, 2 * r, 30));
  const s = measuredSpeed(many, now);
  assert.equal(s.hoursPerDay, null, 'nothing landed in the last 14 days');
  assert.equal(s.medianRatio, 2);
  assert.equal(s.highRatio, 4);
  assert.equal(s.samples, 10);
});
