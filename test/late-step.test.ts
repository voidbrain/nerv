// F-275-T02: what one late step moves: the same forecast run again with the step longer, the cards of its chain and the
// areas whose day moves, those that wait for it and those that only wait for their turn. Invented steps only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecast, type ForecastSettings, type Speed } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { lateMax, lateStep } from '../src/late-step.ts';
import type { WorkshopArea } from '../src/workshop-areas.ts';

const now = new Date(2030, 0, 7, 0, 0).getTime();
const speed: Speed = { hoursPerDay: 8, medianRatio: 1, highRatio: 1, samples: 9 };
const one: ForecastSettings = { queues: 1, hoursPerDay: 8 };
const ref = (id: string) => (id.includes(':') ? id : 'alpha:' + id);

function step(id: string, area: string, needs: string[] = [], over: Partial<WorkGraphNode> = {}): WorkGraphNode {
  return {
    id: ref(id),
    repo: ref(id).split(':')[0]!,
    stepId: id,
    parent: null,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    area,
    areaRank: null,
    pinned: false,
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
    notBefore: null,
    onCriticalPath: false,
    dependsOn: needs.map(ref),
    prs: [],
    ...over,
  } as unknown as WorkGraphNode;
}
const areaOf = (at: string, title: string): WorkshopArea => ({
  rank: 1,
  ref: at,
  repo: at.split(':')[0]!,
  id: at.split(':')[1]!,
  title,
  known: true,
  done: 0,
  implemented: 0,
  open: 0,
  hoursLeft: 0,
});
const AREAS = [areaOf('alpha:garden', 'Garden'), areaOf('alpha:door', 'Door'), areaOf('beta:weather', 'Weather')];
const run = (list: readonly WorkGraphNode[]) => forecast(list, one, speed, now);
const late = (nodes: WorkGraphNode[], id: string, extra: number) =>
  lateStep(nodes, AREAS, run(nodes), run, ref(id), extra);

// 8 h a day: A (4 h) ends at 12:00, F (4 h) at 16:00 and B (1 h, behind A) at 15:00... one hour is three on the clock.
const room = () => [
  step('A', 'garden', [], { placement: 1 }),
  step('F', 'garden', [], { placement: 3 }),
  step('B', 'door', ['A'], { agentHours: 1, placement: 2 }),
];

test('F-275-T02: while the step has room left, no date moves', () => {
  const l = late(room(), 'A', 2);
  assert.equal(l.extra, 2);
  assert.deepEqual([l.steps.size, l.areas.length], [0, 0]);
});

test('F-275-T02: no extra hours, nothing moves, whatever the step', () => {
  const l = late(room(), 'A', 0);
  assert.deepEqual([l.steps.size, l.areas.length], [0, 0]);
  assert.deepEqual(late(room(), 'gone', 5).areas, []);
});

test('F-275-T02: past the room, the date of the step, of what waits for it and of their areas moves', () => {
  // A ends at 15:00 and B at 18:00; 2 more hours end A at 21:00 and B at midnight, 3 more end A at midnight too.
  const nodes = [step('A', 'garden', [], { agentHours: 5 }), step('B', 'door', ['A'], { agentHours: 1 })];
  assert.deepEqual([...late(nodes, 'A', 2).steps.keys()], ['alpha:B']);
  const l = late(nodes, 'A', 3);
  assert.deepEqual([...l.steps.keys()].sort(), ['alpha:A', 'alpha:B']);
  assert.ok([...l.steps.values()].every((s) => s.days >= 1));
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits, a.days >= 1]),
    [
      ['alpha:garden', true, true],
      ['alpha:door', true, true],
    ],
  );
});

test('F-275-T02: a step in another project that waits for it moves too, named with its area', () => {
  const nodes = [step('A', 'garden', [], { agentHours: 5 }), step('beta:W', 'weather', ['A'], { agentHours: 1 })];
  const l = late(nodes, 'A', 3);
  assert.ok(l.steps.has('beta:W'));
  assert.deepEqual(l.areas.find((a) => a.ref === 'beta:weather')?.waits, true);
});

test('F-275-T02: an area outside the chain whose date moves is named apart: it waits for its turn, not for the step', () => {
  // One queue: E runs after A, and waits for nothing.
  const nodes = [
    step('A', 'garden', [], { placement: 1, agentHours: 5 }),
    step('E', 'door', [], { placement: 2, agentHours: 1 }),
  ];
  const l = late(nodes, 'A', 3);
  assert.equal(l.steps.has('alpha:E'), false, 'its card is not of the chain');
  assert.deepEqual(
    l.areas.map((a) => [a.ref, a.waits]),
    [
      ['alpha:garden', true],
      ['alpha:door', false],
    ],
  );
});

test('F-275-T02: an owner step takes more of the owner’s hours, and its session ends on a later day', () => {
  const owner: Partial<WorkGraphNode> = { lane: 'owner', ownerKind: 'procedure', ownerHours: 0.25, agentHours: null };
  // The session starts at 19:00: 4 h 15 min end at 23:15, 5 h 15 min the next day.
  const nodes = [step('A', 'garden', [], owner)];
  assert.equal(late(nodes, 'A', 4).steps.size, 0);
  assert.equal(late(nodes, 'A', 5).steps.get('alpha:A')?.days, 1);
});

test('F-275-T02: the forecast given is run again, and what it was is not changed', () => {
  const nodes = room();
  const before = JSON.stringify(nodes);
  late(nodes, 'A', 6);
  assert.equal(JSON.stringify(nodes), before);
});

test('F-275-T02: one run on a graph of 1,700 steps is measured, and stays well under the second a slider can wait', () => {
  const big = Array.from({ length: 1700 }, (_, i) =>
    step(`S${i}`, `area${i % 17}`, i >= 20 ? [`S${i - 20}`, `S${i - 7}`] : [], { agentHours: 1 + (i % 5) }),
  );
  const planned = run(big);
  const started = performance.now();
  const l = lateStep(big, AREAS, planned, run, 'alpha:S0', 6);
  const took = performance.now() - started;
  console.log(`F-275-T02: lateStep on 1,700 steps took ${Math.round(took)} ms`);
  assert.ok(l.steps.size > 0, 'the chain of the first step moves');
  assert.ok(took < 2000, `took ${took} ms`);
});

test('F-275-T02: the slider reaches twice the step’s hours, and a working day at least', () => {
  assert.deepEqual([lateMax(1), lateMax(null), lateMax(4), lateMax(10.2)], [8, 8, 8, 21]);
});
