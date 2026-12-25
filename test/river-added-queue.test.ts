// B-602: a queue added again with a limit of 1 job showed its old batch, with nothing left to do, as its current work:
// five green ticks, three of them on skipped steps, then a next batch of ten. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as river from '../src/batch-river.ts';
import { DatabaseSync } from 'node:sqlite';
import type { WorkGraphNode } from '../src/live-index.ts';
import { QueueGrants } from '../src/queue-grants.ts';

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

// Review of #2577: a queue limited to 1 job, whose batch was frozen with five open steps, showed five to do; and once its
// one job had run, one more was planned.
const five = [6, 7, 8, 9].map((n) => node(n)).concat({ ...node(1), id: 'alpha:F-001-T10', placement: 10 });
const frozen5 = five.map((n) => ({ step: n.id, state: 'open' }));
const drawn = (o: object) =>
  river
    .riverPlan(five, { queues: 1, ...o })
    .map((b) => [b.round, b.steps.map((s) => s.id), b.done, b.hoursLeft, b.stopsAfter]);

test('B-602: a frozen batch shows only the steps its queue will run, and that it stops after them', () => {
  const current = new Map([[1, frozen5]]);
  assert.deepEqual(drawn({ current, limits: new Map([[1, 1]]) }), [[1, [id(6)], 0, 1, 1]]);
  assert.deepEqual(drawn({ current, limits: new Map([[1, 2]]) }), [[1, [id(6), id(7)], 0, 2, 2]]);
  assert.deepEqual(drawn({ current, limits: new Map([[1, 5]]) }), [[1, five.map((n) => n.id), 0, 5, null]]);
  assert.deepEqual(drawn({ current }), [[1, five.map((n) => n.id), 0, 5, null]]);
});

test('B-602: the job that runs is one of them; a step that cannot start yet is not', () => {
  const current = new Map([[1, frozen5]]);
  const started = new Set([id(7)]);
  assert.deepEqual(drawn({ current, started, limits: new Map([[1, 0]]) }), [[1, [id(7)], 0, 1, 1]]);
  const blocked = five.map((n) => (n.id === id(6) ? { ...n, state: 'blocked', dependsOn: [id(9)] } : n));
  const [b] = river.riverPlan(blocked as WorkGraphNode[], { queues: 1, current, limits: new Map([[1, 1]]) });
  assert.deepEqual(
    b!.steps.map((s) => s.id),
    [id(7)],
  );
});

test('B-602: a verify queue stops at its limit too: its implemented steps are its work', () => {
  const implemented = five.map((n) => ({ ...n, status: 'implemented' }));
  const current = new Map([[1, frozen5.map((s) => ({ ...s, brief: 'verify and close: PR #7 merged' }))]]);
  const [b] = river.riverPlan(implemented, { queues: 1, current, limits: new Map([[1, 1]]) });
  assert.deepEqual([b!.steps.map((s) => s.id), b!.stopsAfter], [[id(6)], 1]);
});

test('B-602: once its jobs are used up a queue shows what it did, plans nothing more, and still holds its steps', () => {
  const limits = new Map([[1, 0]]);
  assert.deepEqual(drawn({ limits }), [], 'no batch planned');
  assert.deepEqual(drawn({ limits, current: new Map([[1, frozen5]]) }), [], 'none of its open steps will run');
  const one = frozen5.map((s, i) => (i ? s : { ...s, state: 'done' }));
  assert.deepEqual(drawn({ limits, current: new Map([[1, one]]) }), [[1, [id(6)], 1, 0, 0]]);
  assert.deepEqual(drawn({ queues: 2, limits, current: new Map([[1, one]]) }), [[1, [id(6)], 1, 0, 0]]);
});

test('B-602: the jobs a queue has left, from its own approval, else from its setting', () => {
  const db = new DatabaseSync(':memory:');
  const grants = new QueueGrants(db);
  const now = new Date('2030-01-08T09:00:00.000Z');
  const row = (state: string, steps: number | null, at: string) =>
    db
      .prepare(
        "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES(?, 1, 'claude', 'default', ?, ?, ?)",
      )
      .run(`g-${at}`, steps, state, at);
  const job = (step: string, grant: string) =>
    db
      .prepare(
        "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, started, round, grant_id) VALUES(1, 1, ?, ?, 'claude', 'default', 'ended', ?, 1, ?)",
      )
      .run(step, `job-${step}`, now.toISOString(), grant);
  assert.equal(grants.jobLimit(1, null, now), null);
  assert.deepEqual(grants.jobLimit(1, 1, now), { left: 1, started: [] }, 'nothing approved yet');
  row('approved', 2, '2030-01-01');
  assert.deepEqual(grants.jobLimit(1, 2, now), { left: 2, started: [] });
  job(id(6), 'g-2030-01-01');
  assert.deepEqual(grants.jobLimit(1, 2, now), { left: 1, started: [id(6)] });
  job(id(7), 'g-2030-01-01');
  db.exec("UPDATE queue_standing SET state = 'ended'");
  assert.deepEqual(grants.jobLimit(1, 2, now), { left: 0, started: [id(6), id(7)] }, 'used up: only a save goes on');
  row('approved', 1, '2030-01-02');
  assert.deepEqual(grants.jobLimit(1, 1, now), { left: 1, started: [] }, 'saved again');
  db.exec("UPDATE queue_standing SET state = 'ended'");
  assert.deepEqual(grants.jobLimit(1, 3, now), { left: 3, started: [] }, 'ended before its jobs were used');
  row('approved', null, '2030-01-03');
  assert.equal(grants.jobLimit(1, 1, now), null, 'approved with no limit');
});

// Second review of #2577: the steps left out were listed as free, with a day; and the one step drawn could be another
// than the one NERV starts.
test('B-602: a step its queue holds past its limit is not free, and what needs it has no day', () => {
  const after = { ...node(2), id: 'alpha:F-002-T02', dependsOn: [id(8)], placement: 11 };
  const free = { ...node(3), id: 'alpha:F-002-T03', placement: 12 };
  const all = [...five, after, free] as WorkGraphNode[];
  const current = new Map([[1, frozen5]]);
  const limits = new Map([[1, 1]]);
  const plan = river.riverPlan(all, { queues: 1, current, limits });
  const held = river.pastLimit(current, limits, plan);
  assert.deepEqual(
    [...held],
    five.slice(1).map((n) => [n.id, 1]),
  );
  const items = all.map((n, i) => ({ id: n.id, start: 1000 * i, end: 1000 * i + 500 }));
  const noEnd = river.noEndSteps(all, plan, new Set(), held);
  const pool = river.riverPool(all, plan, items, 0, [], 'day', noEnd, held);
  assert.deepEqual(
    pool.groups.flatMap((g) => g.steps.map((s) => [s.id, g.at, s.noEnd])),
    [
      [free.id, 6000, null],
      [after.id, null, 1],
    ],
  );
  assert.deepEqual([...river.pastLimit(current, new Map(), plan)], [], 'no limit, nothing held past it');
});

test('B-602: the step drawn is the one NERV starts next', () => {
  const current = new Map([[1, frozen5]]);
  const first = (over: Partial<WorkGraphNode>, limit = 1, more = {}) =>
    river
      .riverPlan([node(6, over), ...five.slice(1)], { queues: 1, current, limits: new Map([[1, limit]]), ...more })[0]!
      .steps.map((s) => s.id);
  assert.deepEqual(first({ prs: [{ number: 12, state: 'open', ci: null }] } as never), [id(7)], 'an open PR');
  assert.deepEqual(first({ claim: { owner: 'x', branch: null, since: null, expires: null } }), [id(7)], 'a claim');
  // A step that waits on another of the batch comes once that one ran.
  assert.deepEqual(first({ dependsOn: [id(7)] }), [id(7)]);
  assert.deepEqual(first({ dependsOn: [id(7)] }, 2), [id(6), id(7)]);
  // With none it can start, the batch keeps the first ones.
  const none = five.map((n) => ({ ...n, state: 'blocked' })) as WorkGraphNode[];
  assert.deepEqual(
    river.riverPlan(none, { queues: 1, current, limits: new Map([[1, 1]]) })[0]!.steps.map((s) => s.id),
    [id(6)],
  );
});

test('B-602: the steps the owner named for a queue come first, as the freeze takes them', () => {
  const named = new Map([[1, ['F-001-T10', id(8)]]]);
  const plan = (o: object) => river.riverPlan(five, { queues: 1, named, ...o }).map((b) => b.steps.map((s) => s.id));
  assert.deepEqual(plan({ limits: new Map([[1, 1]]) }), [['alpha:F-001-T10']]);
  assert.deepEqual(plan({}), [['alpha:F-001-T10', id(8), id(6), id(7), id(9)]]);
  // One the queue had in its last batch is not taken again.
  const closed = new Map([[1, { steps: [{ step: 'alpha:F-001-T10', state: 'done' }], before: [] }]]);
  assert.deepEqual(plan({ closed, limits: new Map([[1, 1]]) }), [[id(8)]]);
  // A planned first step is no step with an open PR: the freeze leaves it out.
  const pr = [node(6, { prs: [{ number: 12, state: 'open', ci: null }] } as never), ...five.slice(1)];
  assert.deepEqual(
    river.riverPlan(pr, { queues: 1, limits: new Map([[1, 1]]) }).map((b) => b.steps.map((s) => s.id)),
    [[id(7)]],
  );
});

test('B-602 + B-612: steps waiting on hidden or above-count steps stay unplanned', () => {
  const afterHidden = node(1, { id: 'alpha:F-002-T01', dependsOn: [id(7)], state: 'locked', placement: 11 });
  const afterAbove = node(2, { id: 'alpha:F-002-T02', dependsOn: [id(9)], state: 'locked', placement: 12 });
  const free = node(3, { id: 'alpha:F-002-T03', placement: 13 });
  const all = [...five, afterHidden, afterAbove, free];
  const current = new Map([
    [1, frozen5.slice(0, 3)],
    [3, frozen5.slice(3)],
  ]);
  const limits = new Map([
    [1, 1],
    [3, 1],
  ]);
  const plan = river.riverPlan(all, { queues: 2, current, limits });
  const of = (queue: number) => plan.filter((b) => b.queue === queue).flatMap((b) => b.steps.map((s) => s.id));
  assert.deepEqual(of(1), [id(6)], 'queue 1 is limited to 1 step');
  assert.deepEqual(of(2), [free.id], 'queue 2 plans neither step waiting on hidden or above-count steps');
  assert.deepEqual(of(3), [id(9), 'alpha:F-001-T10'], 'queue 3 above the count keeps all its open steps');
  assert.equal(plan.find((b) => b.queue === 3)?.stopsAfter, null);
});
