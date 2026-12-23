// B-602: a queue added again with a limit of 1 job showed its old batch, with nothing left to do, as its current work:
// five green ticks, three of them on skipped steps, then a next batch of ten. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as river from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (n: number, over: Partial<WorkGraphNode> = {}) =>
  ({
    id: `alpha:F-001-T0${n}`,
    repo: 'alpha',
    stepId: `F-001-T0${n}`,
    kind: 'step',
    title: `Invented step ${n}`,
    area: 'misc',
    lane: 'agent',
    block: null,
    ownerKind: null,
    remainingHours: null,
    agentHours: 1,
    status: 'planned',
    state: 'available',
    placement: n,
    prs: [],
    category: null,
    agentReady: null,
    claim: null,
    dependsOn: [],
    ...over,
  }) as WorkGraphNode;
const id = (n: number) => `alpha:F-001-T0${n}`;

// The old batch: T01 to T03 skipped (the graph has since closed T01, implemented T02 and left T03 planned with no hours),
// T04 and T05 open in the store, implemented and closed in the graph.
const nodes = [
  node(1, { state: 'done', status: 'closed' }),
  node(2, { status: 'implemented' }),
  node(3, { remainingHours: 0 }),
  node(4, { status: 'implemented' }),
  node(5, { state: 'done', status: 'closed' }),
  node(6),
  node(7),
  node(8),
];
const old = {
  queue: 1,
  batch: 1,
  frozen: '2030-01-01T00:00:00Z',
  closing: { sweep: 'open', updated: null },
  carried: [],
  steps: [1, 2, 3, 4, 5].map((n) => ({
    step: id(n),
    state: n < 4 ? 'skipped' : 'open',
    note: n < 4 ? 'later' : null,
    pr: null,
  })),
};
const byId = new Map(nodes.map((n) => [n.id, n]));

test('B-602: a batch the store still has open, with nothing left to do and nobody on it, is over', () => {
  const over = (b: object, runs = false) => [...river.overQueues([{ ...old, ...b }], byId, () => runs)];
  assert.deepEqual(over({}), [1]);
  assert.deepEqual(over({}, true), [], 'a job or an agent is on it');
  const open = (n: number, more = {}) => [...old.steps, { step: id(n), state: 'open', note: null, pr: null, ...more }];
  assert.deepEqual(over({ steps: open(6) }), [], 'a step is still to do');
  assert.deepEqual(
    over({ steps: old.steps.map((s) => ({ ...s, brief: 'verify and close (implemented): look at it' })) }),
    [],
    'a verify queue has the implemented step to close',
  );
  assert.deepEqual(
    over({ steps: old.steps.map((s) => ({ ...s, state: 'done' })) }),
    [],
    'all done in the store: its own sweep closes it',
  );
  assert.deepEqual(over({ steps: open(99) }), [1], 'a step the graph does not have is no work the River can draw');
});

test('B-602: the batch that is over goes to the past, and the queue plans its next one', () => {
  const lanes = river.servedLanes([old], [], new Set([1]));
  assert.deepEqual(lanes.open, []);
  assert.deepEqual(
    lanes.past.map((b) => [b.queue, b.batch, b.ended, b.steps.map((s) => s.state)]),
    [[1, 1, old.frozen, ['skipped', 'skipped', 'skipped', 'done', 'done']]],
  );
  const plan = river.riverPlan(nodes, { queues: 1, numbers: lanes.numbers, closed: lanes.closed });
  assert.deepEqual([plan[0]!.zone, plan[0]!.number, plan[0]!.done], ['queued', 2, 0]);
  assert.deepEqual(
    plan[0]!.steps.map((s) => s.id),
    [id(6), id(7), id(8)],
  );
});

test('B-602: a skipped step never looks done, whatever the graph says of it', () => {
  const current = new Map([[1, old.steps]]);
  const [b] = river.riverPlan(nodes, { queues: 1, current });
  assert.deepEqual(
    b!.steps.map((s) => river.tickState(s, undefined)),
    ['skipped', 'skipped', 'skipped', 'done', 'done'],
  );
  assert.deepEqual([b!.done, b!.steps.map((s) => s.done)], [2, [false, false, false, true, true]]);
  assert.equal(river.tickState({ id: id(1), done: true, skipped: true }, undefined), 'skipped');
});

test('B-602: a queue limited to N jobs plans N steps and no more; the others get the rest', () => {
  const left = [6, 7, 8].map(id);
  const planned = (o: object) =>
    river.riverPlan(nodes, { queues: 1, ...o }).map((b) => [b.queue, b.round, b.steps.map((s) => s.id)]);
  assert.deepEqual(planned({ limits: new Map([[1, 1]]) }), [[1, 1, [left[0]]]]);
  assert.deepEqual(planned({ limits: new Map([[1, 2]]) }), [[1, 1, left.slice(0, 2)]]);
  assert.deepEqual(planned({}), [[1, 1, left]]);
  assert.deepEqual(planned({ queues: 2, limits: new Map([[1, 1]]) }), [
    [1, 1, [left[0]]],
    [2, 1, left.slice(1)],
  ]);
  // The running batch's open steps count first.
  const current = new Map([[1, [{ step: left[0]!, state: 'open' }]]]);
  assert.deepEqual(planned({ current, limits: new Map([[1, 2]]) }), [
    [1, 1, [left[0]]],
    [1, 2, [left[1]]],
  ]);
});

test("B-602: what a queue still needs from the owner, from its batch's grant and its own", () => {
  const g = (state: string) => ({ state });
  assert.equal(river.ownerApproval(null, null), 'next', 'no card yet');
  assert.equal(river.ownerApproval(null, g('ended')), 'next', 'a Pause ended it');
  assert.equal(river.ownerApproval(null, g('proposed')), 'waits');
  assert.equal(river.ownerApproval(g('proposed'), null), 'waits', "the batch's own card");
  assert.equal(river.ownerApproval(null, g('approved')), null);
  assert.equal(river.ownerApproval(g('approved'), null), null);
  assert.equal(river.ownerApproval(null, g('refused')), null, 'asked again only by a save');
  assert.equal(river.ownerApproval(g('refused'), g('ended')), null);
});
