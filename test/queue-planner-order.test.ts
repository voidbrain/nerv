// F-256-T29: inside an area a freeze takes the steps in the planner's order. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freezeBatch } from '../src/queues.ts';
import { planOrder, type Plan, type PlanLine } from '../src/planner.ts';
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
    ...over,
  }) as unknown as WorkGraphNode;

const NOW = new Date('2026-12-31T12:00:00Z');
const line = (id: string, why: PlanLine<'new'>['why'] | 'begun' | 'bug'): PlanLine<never> =>
  ({ step: 'alpha:' + id, project: 'alpha', title: id, hours: 1, why }) as unknown as PlanLine<never>;
const planAt = (at: Date, next: PlanLine<never>[]): Plan => ({
  at: at.toISOString(),
  room: [],
  next,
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
  const order = planOrder(planAt(NOW, [line('A3', 'bug'), line('A2', 'begun'), line('A1', 'new')]), NOW);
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
  const order = planOrder(planAt(NOW, [line('A3', 'bug')]), NOW);
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), order })), ['P', 'A3', 'A1', 'A2']);
});

test('F-256-T29: a plan older than three hours is not followed', () => {
  const next = [line('A2', 'bug')];
  assert.equal(planOrder(planAt(new Date(NOW.getTime() - 3 * 3_600_000 - 1000), next), NOW), undefined);
  assert.equal(planOrder(null, NOW), undefined);
  assert.ok(planOrder(planAt(new Date(NOW.getTime() - 2 * 3_600_000), next), NOW));
});
