// F-258-T10: two figures for two questions: the jobs' working time for hours and batches, the wait to land for dates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, landsAt, measuredSpeed } from '../src/forecast.ts';
import { workHours } from '../src/work-hours.ts';
import { freezeBatch } from '../src/queues.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const HOUR = 3_600_000;
const now = new Date(2030, 0, 7, 9, 0).getTime();
const node = (id: string, over: Partial<WorkGraphNode> = {}) =>
  ({
    id: `alpha:${id}`,
    repo: 'alpha',
    stepId: id,
    parent: 'F-001',
    kind: 'step',
    lane: 'agent',
    area: 'misc',
    ownerKind: null,
    remainingHours: null,
    agentHours: 2,
    ownerHours: null,
    estimate: 2,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    placement: 1,
    closedOn: null,
    implementedOn: null,
    notBefore: null,
    prs: [],
    agentReady: true,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
    ...over,
  }) as unknown as WorkGraphNode;
/** As the live index serves a closed step: no hours left, its first estimate apart. */
const closed = (id: string, first: number | null, actual: number | null) =>
  node(id, {
    state: 'done',
    status: 'closed',
    agentHours: 0,
    estimate: 0,
    firstHours: first,
    actualHours: actual,
    closedOn: new Date(now - 24 * HOUR).toISOString(),
  });
const five = (first: number | null) => [1, 2, 3, 4, 5].map((n) => closed(`F-001-T0${n}`, first, 0.5));

test('F-258-T10: a closed step is a sample by its first estimate; without it there is none yet', () => {
  assert.deepEqual([measuredSpeed(five(2), now).samples, measuredSpeed(five(2), now).medianRatio], [5, 0.25]);
  assert.deepEqual([measuredSpeed(five(null), now).samples, measuredSpeed(five(null), now).medianRatio], [0, 1]);
});

test('F-258-T10: the speed of a day counts a closed step without real hours at what such steps took', () => {
  const nodes = [...five(2), ...Array.from({ length: 23 }, (_, i) => closed(`F-002-T${i}`, 2, null))];
  assert.equal(measuredSpeed(nodes, now).hoursPerDay, 1, '28 steps of half an hour in 14 days');
});

test('F-258-T10: hours that already come from closed steps are not corrected again, and none is under a quarter', () => {
  assert.equal(workHours(node('A', { agentHours: 4 }), 0.25), 1);
  assert.equal(workHours(node('A', { agentHours: 2 }), 0.01), 0.25);
  assert.equal(workHours(node('A', { agentHours: 2, hoursFrom: 'samples' }), 0.25), 2);
});

test('F-258-T10: a batch does not shrink because pull requests wait to land', () => {
  const open = Array.from({ length: 8 }, (_, i) => node(`F-003-T0${i + 1}`));
  const batch = (landingHours: number) => {
    const { medianRatio } = measuredSpeed([...five(2), ...open], now, 1, landingHours);
    return freezeBatch(open, { taken: new Set(), hours: 4, ratio: medianRatio }).length;
  };
  assert.equal(batch(0.1), 8);
  assert.equal(batch(48), 8);
});

test('F-258-T10: a date is the working time and then the wait to land, kept apart', () => {
  const speed = { hoursPerDay: 24, medianRatio: 1, highRatio: 1, samples: 5, landingHours: 3 };
  const f = forecast([node('A')], { queues: 1, hoursPerDay: 24 }, speed, now);
  assert.equal(f.items[0]!.end, now + 2 * HOUR);
  assert.equal(f.items[0]!.wait, 3 * HOUR);
  assert.equal(landsAt(f.items[0]!), now + 5 * HOUR);
  assert.equal(f.last, now + 5 * HOUR);
});

test('F-258-T10: what depends on a step starts once that step is on main', () => {
  const speed = { hoursPerDay: 24, medianRatio: 1, highRatio: 1, samples: 5, landingHours: 3 };
  const nodes = [node('A'), node('B', { dependsOn: ['alpha:A'], placement: 2 })];
  const f = forecast(nodes, { queues: 2, hoursPerDay: 24 }, speed, now);
  assert.equal(f.items.find((i) => i.id === 'alpha:B')!.start, now + 5 * HOUR);
});
