// B-602: a queue added again with a limit of 1 job showed its old batch, with nothing left to do, as its current work:
// five green ticks, three of them on skipped steps, then a next batch of ten. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import * as river from '../src/batch-river.ts';
import { DatabaseSync } from 'node:sqlite';
import type { WorkGraphNode } from '../src/live-index.ts';
import { QueueGrants } from '../src/queue-grants.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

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

test("B-602: what a queue still needs from the owner, from its batch's grant, runner and Save", () => {
  const g = (state: string, cover: string | null = null) => ({ state, cover });
  const claude = { runner: 'claude', standingLive: false };
  const local = { runner: 'opencode-local', standingLive: false };
  assert.equal(river.ownerApproval(null, claude), 'save', 'sandboxed runner waits for Save, not a card');
  assert.equal(river.ownerApproval(null, { ...claude, standingLive: true }), null, 'covered by Save');
  assert.equal(river.ownerApproval(null, { ...claude, ended: true }), null, 'end time passed: promises nothing');
  assert.equal(river.ownerApproval(null, local), 'next', 'opencode-local asks with a start card');
  assert.equal(river.ownerApproval(null, { ...local, ended: true }), null, 'opencode-local past end');
  assert.equal(river.ownerApproval(g('proposed'), local), 'waits', 'waiting opencode-local card');
  assert.equal(river.ownerApproval(g('proposed'), claude), 'waits', 'waiting start card on sandboxed runner');
  assert.equal(river.ownerApproval(g('approved'), claude), null, 'own approved card');
  assert.equal(river.ownerApproval(g('approved', 'g1'), { ...claude, standingLive: true }), null, 'covered batch');
  assert.equal(river.ownerApproval(g('approved', 'g1'), claude), 'save', 'covered batch whose Save ended');
  assert.equal(river.ownerApproval(g('approved', 'g1'), { ...claude, ended: true }), null);
  assert.equal(river.ownerApproval(g('refused'), local), null, 'refused card: health says why');
  assert.equal(river.ownerApproval(g('refused'), claude), null);
  assert.equal(river.NEEDS_SAVE.en, 'waits for your Save: press Save in the River');
  assert.equal(river.NEEDS_SAVE.it, 'aspetta il tuo Salva: premi Salva nel River');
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

test("F-185-T61: the steps past a queue's jobs are drawn as a draft, in its order, and counted as no planned work", () => {
  const current = new Map([[1, frozen5]]);
  const [b] = river.riverPlan(five, { queues: 1, current, limits: new Map([[1, 2]]) });
  assert.deepEqual(
    b!.draft?.map((s) => s.id),
    [id(8), id(9), 'alpha:F-001-T10'],
  );
  assert.deepEqual(
    b!.steps.map((s) => s.id),
    [id(6), id(7)],
  );
  assert.equal(b!.hoursLeft, 2, 'a draft adds no hours');
  const [all] = river.riverPlan(five, { queues: 1, current, limits: new Map([[1, 5]]) });
  assert.deepEqual(all!.draft ?? [], [], 'nothing is over the limit: no draft');
  const [free] = river.riverPlan(five, { queues: 1, current });
  assert.deepEqual(free!.draft ?? [], [], 'a queue without end has none');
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

test('F-256-T53: a step its queue still has to check is to do, not done, and what it did check is done', () => {
  const implemented = five.map((n) => ({ ...n, status: 'implemented' }));
  const brief = 'verify and close (implemented): PR #7 merged';
  const steps = frozen5.map((s, i) => ({ ...s, brief, state: i ? 'open' : 'done' }));
  const [b] = river.riverPlan(implemented, { queues: 1, current: new Map([[1, steps]]) });
  assert.deepEqual(
    b!.steps.map((s) => s.done),
    steps.map((_, i) => i === 0),
  );
  assert.deepEqual([b!.done, b!.status], [1, 'running']);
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
  // Legacy pre-F-268 proposed row is never live and never overrides the saved step limit.
  db.exec('DELETE FROM queue_standing');
  row('proposed', null, '2030-01-04');
  assert.deepEqual(grants.jobLimit(1, 1, now), { left: 1, started: [] }, 'legacy proposed row with no steps');
  db.exec('DELETE FROM queue_standing');
  row('proposed', 5, '2030-01-05');
  assert.deepEqual(grants.jobLimit(1, 1, now), { left: 1, started: [] }, 'legacy proposed row with other steps');
});

test('B-602: servedLimits keeps a whole batch on its lane and never lets an over batch overwrite the next limit', () => {
  const twoOpen = [{ state: 'open' }, { state: 'open' }];
  const fromRuns = new Map([
    [1, 1],
    [2, 3],
    [3, 1],
    [4, 2],
    [5, 1],
  ]);
  const served = [
    { queue: 1, steps: twoOpen, limit: { left: 1 }, whole: true },
    { queue: 2, steps: [{ state: 'done' }], limit: { left: 2 } },
    { queue: 3, steps: twoOpen, limit: { left: 1 }, whole: true },
    { queue: 4, steps: [{ state: 'done' }], limit: { left: 0 } },
    { queue: 5, steps: twoOpen, limit: null },
  ];
  // Queue 1 is over (not in open), queue 3 is open on its lane.
  const limits = river.servedLimits(fromRuns, served, new Set([3, 5]), 5);
  assert.equal(limits.get(1), 1, 'over batch with own card does not overwrite the new run limit');
  assert.equal(limits.get(2), 2, 'closed batch keeps remaining jobs of its standing grant');
  assert.equal(limits.get(3), 2, 'open batch on its own card runs whole');
  assert.equal(limits.get(4), 0, 'used-up closed batch stays at 0');
  assert.equal(limits.has(5), false, 'standing grant with no limit removes the run limit');
});

test('B-602: GET /api/live-index/queue-batches reports Save, card and run limits as the supervisor does', async () => {
  const nowMs = Date.parse('2030-01-08T09:00:00.000Z');
  const store = new Store(':memory:');
  const token = 't'.repeat(32);
  const server = makeServer(store, token, { clock: () => nowMs });
  try {
    Object.assign(store, { queueHealth: () => [] });
    const run = (runner: 'claude' | 'opencode-local', queue: number, until?: { steps: number } | { at: number }) => ({
      runner,
      model: 'default',
      start: 'now' as const,
      queue,
      ...(until ? { until } : {}),
    });
    store.forecastSettings().save({
      queues: 8,
      runs: [
        run('claude', 1, { steps: 1 }),
        run('claude', 2, { steps: 1 }),
        run('claude', 3, { at: nowMs - 60_000 }),
        run('claude', 4),
        run('claude', 5),
        run('opencode-local', 6, { steps: 1 }),
        run('opencode-local', 7, { at: nowMs - 60_000 }),
        run('claude', 8, { steps: 1 }),
      ],
    });
    for (let q = 1; q <= 7; q++) store.queues().freeze(q, [id(q)]);
    store.queues().freeze(8, [id(8), id(9)]);
    // Queue 2: legacy proposed standing row with steps = null.
    store.db.exec(
      "INSERT INTO queue_standing(id, queue, runner, model, steps, state, created) VALUES('legacy', 2, 'claude', 'default', NULL, 'proposed', '2030-01-01')",
    );
    // Queue 4: live approved standing grant.
    const g4 = { queue: 4, runner: 'claude' as const, model: 'default', base: null };
    store.queues().grants.setStanding(g4, 'ap-4', new Date(nowMs));
    // Queue 5: real waiting start card (e.g. switch offer) on a sandboxed queue.
    const b5 = store.queues().current(5)!;
    store.queues().grants.propose(5, 1, b5.frozen, [{ step: id(5), repo: 'alpha', runner: 'codex', model: 'default' }]);
    // Queue 8: batch approved on its own card (cover = null) with 2 open steps and until { steps: 1 }.
    const b8 = store.queues().current(8)!;
    store
      .queues()
      .grants.propose(8, 1, b8.frozen, [{ step: id(8), repo: 'alpha', runner: 'claude', model: 'default' }]);
    store.queues().grants.setApproval(8, 1, 1, 'ap-8');
    store.queues().grants.approve(8, 1, 'ap-8');

    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/live-index/queue-batches`, {
      headers: { authorization: `Bearer ${token}`, connection: 'close' },
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      batches: {
        queue: number;
        approval?: string;
        limit?: { left: number; started: string[] } | null;
        whole?: boolean;
      }[];
    };
    const byQueue = new Map(data.batches.map((b) => [b.queue, b]));
    assert.equal(byQueue.get(1)?.approval, 'save', 'unsaved claude queue waits for Save');
    assert.deepEqual(byQueue.get(1)?.limit, { left: 1, started: [] });
    assert.equal(byQueue.get(2)?.approval, 'save', 'legacy proposed standing row still waits for Save');
    assert.deepEqual(byQueue.get(2)?.limit, { left: 1, started: [] }, 'legacy proposed row does not clear step limit');
    assert.equal(byQueue.get(3)?.approval, undefined, 'claude queue past its end time promises nothing');
    assert.equal(byQueue.get(4)?.approval, undefined, 'saved claude queue needs nothing');
    assert.equal(byQueue.get(5)?.approval, 'waits', 'real waiting start card on claude queue');
    assert.equal(byQueue.get(6)?.approval, 'next', 'opencode-local queue asks with a card next');
    assert.equal(byQueue.get(7)?.approval, undefined, 'opencode-local queue past its end time promises nothing');
    assert.deepEqual(byQueue.get(8)?.limit, { left: 1, started: [] }, 'whole batch keeps the run limit separate');
    assert.equal(byQueue.get(8)?.whole, true);
    assert.equal(byQueue.get(8)?.approval, undefined);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  }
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
  const items = all.map((n, i) => ({ id: n.id, start: 1000 * i, workEnd: 1000 * i + 500 }));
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
