// F-256-T29: inside an area a freeze takes the steps in the planner's order. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freezeBatch } from '../src/queues.ts';
import { planNext, planOrder, type Plan } from '../src/planner.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: 'alpha:' + id,
    repo: 'alpha',
    stepId: id,
    parent: null,
    kind: 'step',
    title: 'Step ' + id,
    lane: 'agent',
    area: 'river',
    areaRank: null,
    pinned: false,
    block: null,
    placement: null,
    ownerKind: null,
    agentHours: 1,
    estimate: 1,
    status: 'planned',
    state: 'available',
    claim: null,
    dependsOn: [],
    unlocks: [],
    prs: [],
    ...over,
  }) as unknown as WorkGraphNode;

const NOW = new Date('2026-12-31T12:00:00Z');
const planAt = (at: Date, order: string[]): Plan => ({
  at: at.toISOString(),
  room: [],
  next: [],
  order: order.map((id) => 'alpha:' + id),
  look: [],
  more: {},
});
const ids = (xs: readonly string[]) => xs.map((x) => x.split(':')[1]);

test('F-256-T29: inside an area the planner order wins, the areas keep their places', () => {
  const nodes = [
    node('A1', { placement: 1 }),
    node('B1', { placement: 2, area: 'chat' }),
    node('A2', { placement: 3 }),
    node('A3', { placement: 4 }),
  ];
  const order = planOrder(planAt(NOW, ['A3', 'A2', 'A1']), NOW);
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), order })), ['A3', 'A2', 'A1']);
  // Without a plan the committed order holds.
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set() })), ['A1', 'A2', 'A3']);
  // The other area still comes where it was: first, it leads the batch.
  const chatFirst = [node('B0', { placement: 0, area: 'chat' }), ...nodes];
  assert.deepEqual(ids(freezeBatch(chatFirst, { taken: new Set(), order })), ['B0', 'B1']);
});

test('F-256-T29: a step the plan does not name goes after the ones it names; a pinned step stays', () => {
  const nodes = [
    node('P', { placement: 1, pinned: true }),
    node('A1', { placement: 2 }),
    node('A2', { placement: 3 }),
    node('A3', { placement: 4 }),
  ];
  const order = planOrder(planAt(NOW, ['A3']), NOW);
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), order })), ['P', 'A3', 'A1', 'A2']);
});

test('F-256-T29: a plan older than three hours is not followed', () => {
  const next = ['A2'];
  assert.equal(planOrder(planAt(new Date(NOW.getTime() - 3 * 3_600_000 - 1000), next), NOW), undefined);
  assert.equal(planOrder(null, NOW), undefined);
  assert.ok(planOrder(planAt(new Date(NOW.getTime() - 2 * 3_600_000), next), NOW));
});

test('F-256-T29: each fault goes before new work, also those the plan does not show', () => {
  // The page names four of each reason; the queues follow the whole order.
  const faults = [1, 2, 3, 4, 5, 6].map((n) => node(`B-00${n}-T01`, { placement: 10 + n }));
  const nodes = [node('F-001-T01', { placement: 1 }), ...faults];
  const facts = {
    records: [],
    taken: new Set<string>(),
    worked: new Map<string, string>(),
    findings: [],
    outcomes: [],
  };
  const plan = planNext({ nodes, ...facts, repairs: [], unowned: [], usage: [] }, NOW);
  assert.equal(plan.next.filter((l) => l.why === 'bug').length, 4);
  const batch = ids(freezeBatch(nodes, { taken: new Set(), order: planOrder(plan, NOW) }));
  assert.deepEqual(batch, [...faults.map((n) => n.stepId), 'F-001-T01']);
});

test("F-256-T29: a keeper's repair, which no plan names as a step, stays before the plan's steps of its area", () => {
  const nodes = [node('K-001-T01', { placement: -1 }), node('A1', { placement: 1 }), node('A2', { placement: 2 })];
  const order = planOrder(planAt(NOW, ['A2', 'A1']), NOW);
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), order })), ['K-001-T01', 'A2', 'A1']);
});

test('F-256-T29: a plan kept before it had the whole order is not followed', () => {
  const { order: _none, ...old } = planAt(NOW, ['A2']);
  assert.equal(planOrder(old, NOW), undefined);
});
