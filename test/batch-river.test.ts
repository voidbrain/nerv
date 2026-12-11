// F-181-T03: the batch river's plan: each queue's closed batch now (F-164-T12) and the batches its refill would make
// after it, from the Workshop order, with their forecast start. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riverBlocks, riverDays, riverFind, riverPlan } from '../src/batch-river.ts';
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

// F-181-T05: the future zone by day: each day's future batches, its night with the free hours left, its session.
test('riverDays lists the next days with their future batches, nights and free hours, and sessions', () => {
  const now = new Date(2026, 11, 10, 9, 0).getTime();
  const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
  const days = riverDays(
    [
      { id: 'q1-b2', zone: 'future', start: at(10, 14) },
      { id: 'q1-b3', zone: 'future', start: at(12, 9) },
      { id: 'q1-b1', zone: 'running', start: at(10, 9) },
      { id: 'q2-b4', zone: 'future', start: at(30, 9) },
      { id: 'q2-b2', zone: 'future', start: null },
    ],
    {
      nights: [{ day: '2026-12-10', items: ['alpha:F-1'], hours: 1.5 }],
      sessions: [{ day: '2026-12-11', items: ['alpha:F-2'], minutes: 30, confirmed: false }],
    },
    { now, perNight: 4, count: 3 },
  );
  assert.deepEqual(days, [
    { day: '2026-12-10', batches: ['q1-b2'], night: { used: 1.5, free: 2.5 }, session: null },
    { day: '2026-12-11', batches: [], night: { used: 0, free: 4 }, session: { minutes: 30, confirmed: false } },
    { day: '2026-12-12', batches: ['q1-b3'], night: { used: 0, free: 4 }, session: null },
  ]);
  // With the night queue off, no day has a night.
  const off = riverDays([], { nights: [], sessions: [] }, { now, perNight: null, count: 1 });
  assert.deepEqual(off, [{ day: '2026-12-10', batches: [], night: null, session: null }]);
});

test('B-294: the river shows a merged step as waiting for verification, never as next', () => {
  const nodes = [node('MERGED', { placement: 1, status: 'implemented' }), node('WORK', { placement: 2 })];
  const [batch] = riverPlan(nodes, { queues: 1 });
  assert.deepEqual(
    batch!.steps.map((s) => [s.id, s.next, s.verify]),
    [
      ['alpha:MERGED', false, true],
      ['alpha:WORK', true, false],
    ],
  );
});

test("F-181-T07: a queue's batch kept in NERV's store runs as it is, its closed and implemented steps counted done", () => {
  const nodes = [
    node('A', { placement: 0, state: 'done', status: 'closed' }),
    node('B', { placement: 1, status: 'implemented', remainingHours: 2 }),
    node('C', { placement: 2, agentHours: 3 }),
    node('D', { placement: 3, agentHours: 1.5 }),
    node('E', { placement: 4 }),
  ];
  const current = new Map([
    [
      1,
      [
        { step: 'alpha:A', state: 'done' },
        { step: 'alpha:B', state: 'open' },
        { step: 'alpha:C', state: 'open' },
        { step: 'alpha:D', state: 'open' },
        { step: 'alpha:gone', state: 'open' },
      ],
    ],
  ]);
  const [b1, b2] = riverPlan(nodes, { queues: 1, current });
  assert.deepEqual(steps(b1!), ['A', 'B', 'C', 'D']);
  assert.deepEqual(
    b1!.steps.map((s) => s.done),
    [true, true, false, false],
  );
  assert.equal(b1!.done, 2);
  assert.equal(b1!.hoursLeft, 4.5, 'only the open steps count, never the merged one');
  assert.equal(b1!.steps.find((s) => s.next)?.id, 'alpha:C');
  assert.deepEqual(steps(b2!), ['E'], 'the next batch never takes a step the kept batch holds');
});

test('F-181-T07: a kept batch with no open step left is replaced by the batch frozen now', () => {
  const nodes = [node('A', { placement: 0, state: 'done', status: 'closed' }), node('B', { placement: 1 })];
  const [b1] = riverPlan(nodes, { queues: 1, current: new Map([[1, [{ step: 'alpha:A', state: 'done' }]]]) });
  assert.deepEqual(steps(b1!), ['B']);
  assert.equal(b1!.done, 0);
});

test('F-181-T07: a step that waits on a step of an earlier batch is marked waiting, a startable one is not', () => {
  const nodes = [
    node('A', { placement: 0 }),
    node('B', { placement: 1, state: 'locked', agentReady: false, dependsOn: ['alpha:A'] }),
  ];
  const plan = riverPlan(nodes, { queues: 1 });
  assert.deepEqual(
    plan.flatMap((b) => b.steps.map((s) => [s.id, s.waiting])),
    [
      ['alpha:A', false],
      ['alpha:B', true],
    ],
  );
});

test('F-181-T09: a searched step finds the batch that holds it and the work before it in its queue', () => {
  const nodes = Array.from({ length: 25 }, (_, i) =>
    node('S' + String(i).padStart(2, '0'), { placement: i, agentHours: 2 }),
  );
  const plan = riverPlan(nodes, { queues: 2 });
  // q1-b1 S00..S09, q2-b1 S10..S19, q1-b2 S20..S24: S22 waits on q1-b1 (20 h) and S20, S21 (4 h).
  assert.deepEqual(riverFind(plan, 's22'), { batch: 'q1-b2', step: 'alpha:S22', hours: 24, batches: 1 });
  assert.deepEqual(riverFind(plan, 'alpha:S03'), { batch: 'q1-b1', step: 'alpha:S03', hours: 6, batches: 0 });
  assert.equal(riverFind(plan, 'S99'), null);
  assert.equal(riverFind(plan, ' '), null);
});
