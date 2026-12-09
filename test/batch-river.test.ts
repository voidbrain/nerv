// F-181-T03: the batch river's plan: each queue's closed batch now (F-164-T12) and the batches its refill would make
// after it, from the Workshop order, with their forecast start. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riverBlocks, riverPlan } from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode => ({
  id: (over.repo ?? 'alpha') + ':' + id,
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

const steps = (b: { steps: readonly { id: string }[] }) => b.steps.map((s) => s.id.split(':')[1]);

test("F-181-T03: the running batches are the queues' closed batches now, the queued ones their next refill", () => {
  const nodes = Array.from({ length: 25 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const plan = riverPlan(nodes, { queues: 2 });
  assert.deepEqual(
    plan.map((b) => [b.id, b.queue, b.round, b.zone, b.steps.length]),
    [
      ['q1-b1', 1, 1, 'running', 10],
      ['q2-b1', 2, 1, 'running', 10],
      ['q1-b2', 1, 2, 'queued', 5],
    ],
  );
  assert.deepEqual(steps(plan[0]!).slice(0, 2), ['S00', 'S01']);
  assert.deepEqual(steps(plan[1]!).slice(0, 1), ['S10']);
  assert.equal(plan[0]!.status, 'running');
  assert.equal(plan[2]!.status, 'waiting');
  // The step the queue starts next is marked.
  assert.deepEqual(
    plan[0]!.steps.filter((s) => s.next).map((s) => s.id),
    ['alpha:S00'],
  );
  assert.equal(plan[2]!.steps.filter((s) => s.next).length, 0);
});

test('F-181-T03: a later batch takes the steps whose prerequisites an earlier batch finishes, and says so', () => {
  const nodes = [
    node('A', { placement: 1 }),
    node('B', { placement: 2, state: 'locked', dependsOn: ['alpha:A'] }),
    node('C', { placement: 3, state: 'locked', dependsOn: ['alpha:B'] }),
    node('D', { placement: 4, state: 'locked', dependsOn: ['alpha:C'] }),
    node('X', { placement: 5, state: 'locked', dependsOn: ['alpha:GONE'] }),
  ];
  const plan = riverPlan(nodes, { queues: 1, rounds: 3 });
  assert.deepEqual(
    plan.map((b) => [b.id, b.zone, steps(b), b.dependsOn]),
    [
      ['q1-b1', 'running', ['A'], []],
      ['q1-b2', 'queued', ['B'], ['q1-b1']],
      ['q1-b3', 'future', ['C'], ['q1-b2']],
    ],
  );
});

test('F-181-T03: owner, done and blocked steps stay out; hours left and the forecast start per batch', () => {
  const nodes = [
    node('A', { placement: 1, remainingHours: 1.5 }),
    node('B', { placement: 2, remainingHours: null, agentHours: 2 }),
    node('OWN', { placement: 0, ownerKind: 'check', lane: 'owner' }),
    node('DONE', { placement: 0, state: 'done' }),
    node('WALL', { placement: 0, state: 'locked', block: { kind: 'owner', id: 'alpha:OWN' } }),
  ];
  const starts = new Map([
    ['alpha:A', 2000],
    ['alpha:B', 1000],
  ]);
  const [only, ...rest] = riverPlan(nodes, { queues: 1, starts });
  assert.equal(rest.length, 0);
  assert.deepEqual(steps(only!), ['A', 'B']);
  assert.equal(only!.hoursLeft, 3.5);
  assert.equal(only!.start, 1000);
  assert.equal(riverPlan(nodes, { queues: 1 })[0]!.start, null);
});

test('F-181-T03: the blockers on the road are the distinct blocks open steps reach, in order', () => {
  const block = { kind: 'owner' as const, id: 'alpha:OWN' };
  const nodes = [
    node('A', { placement: 2, state: 'locked', block }),
    node('B', { placement: 1, state: 'locked', block }),
    node('C', { placement: 3, state: 'locked', block: { kind: 'unknown' as const, id: 'alpha:C' } }),
    node('D', { placement: 4, state: 'done', block: { kind: 'owner' as const, id: 'alpha:Z' } }),
  ];
  assert.deepEqual(riverBlocks(nodes), [block, { kind: 'unknown', id: 'alpha:C' }]);
});
