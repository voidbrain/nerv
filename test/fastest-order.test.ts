// F-170-T20: Fastest order: an order that ends a goal soonest, proposed as a positions draft. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast } from '../src/forecast.ts';
import { daysGained, fastestOrder, goalDaysGained, placeByPositions } from '../src/fastest-order.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const now = new Date(2030, 0, 7, 9, 0).getTime();
const flat = { hoursPerDay: null, medianRatio: 1, highRatio: 1, samples: 0 };
const settings = { queues: 2, hoursPerDay: 6 };

const node = (id: string, area: string, hours: number, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: 'alpha:' + id,
  repo: 'alpha',
  stepId: id,
  parent: id.slice(0, 5),
  kind: 'step',
  title: 'Step ' + id,
  lane: 'agent',
  runner: null,
  areas: [area],
  area,
  areaRank: null,
  pinned: false,
  block: null,
  placement: null,
  ownerKind: null,
  remainingHours: hours,
  agentHours: hours,
  ownerHours: null,
  estimate: hours,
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
  notBefore: null,
  prs: [],
  category: null,
  agentReady: null,
  claim: null,
  onCriticalPath: false,
  dependsOn: [],
  unlocks: [],
  mustFollow: [],
  mustPrecede: [],
  ...over,
});

// Area core (first in the area order): two short steps. Area docs: a chain of three 4 h steps.
const graph = (): WorkGraphNode[] => [
  node('F-001-T01', 'core', 2),
  node('F-001-T02', 'core', 2),
  node('F-002-T01', 'docs', 4, { unlocks: ['alpha:F-002-T02'] }),
  node('F-002-T02', 'docs', 4, { dependsOn: ['alpha:F-002-T01'], unlocks: ['alpha:F-002-T03'] }),
  node('F-002-T03', 'docs', 4, { dependsOn: ['alpha:F-002-T02'] }),
];
const positions = { now: [], areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T02'] } };
const areaOrder = ['alpha:core', 'alpha:docs'];

test('F-170-T20: placement follows Now, then the area order, then each area by its positions', () => {
  const placed = placeByPositions(graph(), { now: ['alpha:F-002-T03'], areas: positions.areas }, areaOrder);
  const order = [...placed].sort((a, b) => a.placement! - b.placement!).map((n) => n.stepId);
  assert.deepEqual(order, ['F-002-T03', 'F-001-T01', 'F-001-T02', 'F-002-T01', 'F-002-T02']);
});

test('F-170-T20: everything, areas free to move: the longest chain goes first and the last step lands sooner', () => {
  const nodes = graph();
  const proposal = fastestOrder(nodes, positions, areaOrder, { kind: 'all' }, true);
  assert.deepEqual(proposal.areaOrder, ['alpha:docs', 'alpha:core'], 'the area with the 12 h chain moves first');
  const before = forecast(placeByPositions(nodes, positions, areaOrder), settings, flat, now);
  const after = forecast(placeByPositions(nodes, proposal.positions, proposal.areaOrder), settings, flat, now);
  assert.ok(after.last! < before.last!, 'with two queues the chain no longer waits behind the short steps');
  const gains = daysGained(before, after);
  assert.deepEqual(
    gains.map((g) => [g.area, g.days]),
    [
      ['alpha:docs', 0.3],
      ['alpha:core', -0.3],
    ],
    'each area with its days gained (a negative number: it lands later), one decimal',
  );
});

test('F-170-T20: the area order is kept unless the owner lets it move', () => {
  const proposal = fastestOrder(graph(), positions, areaOrder, { kind: 'all' }, false);
  assert.deepEqual(proposal.areaOrder, areaOrder);
});

test('F-170-T20: inside an area the longest remaining chain goes first, never before its prerequisite', () => {
  const nodes = [
    node('F-001-T01', 'core', 1),
    node('F-001-T02', 'core', 1, { unlocks: ['alpha:F-001-T03'] }),
    node('F-001-T03', 'core', 4, { dependsOn: ['alpha:F-001-T02'] }),
  ];
  const p = { now: [], areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'] } };
  const proposal = fastestOrder(nodes, p, ['alpha:core'], { kind: 'all' }, false);
  assert.deepEqual(proposal.positions.areas['alpha:core'], ['alpha:F-001-T02', 'alpha:F-001-T03', 'alpha:F-001-T01']);
});

test("F-170-T20: at an equal chain the owner's step goes first", () => {
  const nodes = [node('F-001-T01', 'core', 2), node('F-001-T02', 'core', 2, { ownerKind: 'decision', lane: 'owner' })];
  const proposal = fastestOrder(nodes, positions, ['alpha:core'], { kind: 'all' }, false);
  assert.deepEqual(proposal.positions.areas['alpha:core'], ['alpha:F-001-T02', 'alpha:F-001-T01']);
});

test('F-170-T20: a record goal: its steps and their prerequisites go first; other areas and Now pins are kept', () => {
  const nodes = [...graph(), node('F-003-T01', 'core', 1, { dependsOn: ['alpha:F-001-T02'] })];
  const p = {
    now: ['alpha:F-001-T01'],
    areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-003-T01'] },
  };
  const proposal = fastestOrder(nodes, p, areaOrder, { kind: 'record', ref: 'alpha:F-003' }, true);
  // F-170-T28 changed this on purpose: with the order free to move, the chain head is also pinned after the kept pins.
  assert.deepEqual(proposal.positions.now, ['alpha:F-001-T01', 'alpha:F-001-T02'], 'Now pins are kept, the head added');
  assert.deepEqual(proposal.positions.areas['alpha:core'], ['alpha:F-001-T02', 'alpha:F-003-T01', 'alpha:F-001-T01']);
  assert.equal(proposal.positions.areas['alpha:docs'], undefined, 'an area outside the goal keeps its positions');
  assert.deepEqual(proposal.areaOrder, areaOrder, 'the goal is already in the first area');
});

test('F-170-T20: an area goal moves that area first when the area order may move', () => {
  const proposal = fastestOrder(graph(), positions, areaOrder, { kind: 'area', ref: 'alpha:docs' }, true);
  assert.deepEqual(proposal.areaOrder, ['alpha:docs', 'alpha:core']);
  assert.deepEqual(proposal.positions.areas['alpha:core'], positions.areas['alpha:core']);
});

test("F-170-T20: the goal's own days gained: its last open step, sooner with the proposal", () => {
  const nodes = graph();
  const goal = { kind: 'area', ref: 'alpha:docs' } as const;
  const proposal = fastestOrder(nodes, positions, areaOrder, goal, true);
  const before = forecast(placeByPositions(nodes, positions, areaOrder), settings, flat, now);
  const after = forecast(placeByPositions(nodes, proposal.positions, proposal.areaOrder), settings, flat, now);
  assert.equal(goalDaysGained(nodes, goal, before, after), 0.3);
});

test("F-170-T28: areas free to move: the head of each area's longest chain is pinned in Now, the owner's first", () => {
  const nodes = [...graph(), node('F-004-T01', 'core', 2, { ownerKind: 'decision', lane: 'owner' })];
  const moved = fastestOrder(nodes, positions, areaOrder, { kind: 'all' }, true);
  assert.deepEqual(moved.pinned, ['alpha:F-004-T01', 'alpha:F-002-T01']);
  assert.deepEqual(moved.positions.now, moved.pinned);
  const fixed = fastestOrder(nodes, positions, areaOrder, { kind: 'all' }, false);
  assert.deepEqual(fixed.pinned, []);
  assert.deepEqual(fixed.positions.now, []);
});
