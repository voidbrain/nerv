// F-181-T03: the batch river's plan: each queue's closed batch now (F-164-T12) and the batches its refill would make
// after it, from the Workshop order, with their forecast start. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipMark } from '../src/queues.ts';
import {
  heldSkipSteps,
  laneStatus,
  laneRuns,
  servedLanes,
  waitReason,
  tickState,
  MILESTONE_FEATURE_STEPS,
  riverBlocks,
  riverCarries,
  riverFind,
  openMilestones,
  riverPast,
  riverPlan,
  heldElsewhere,
  noEndSteps,
  riverPool,
  riverTimes,
  knownWaitEnds,
  unknownWaitQueues,
  repoLanding,
  overNumberText,
  queueOverNumber,
} from '../src/batch-river.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { forecastQueues, type QueueControlState } from '../src/queue-runs.ts';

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

// B-334-T01 (owner 2026-12-11, "this the real situation?"): only a batch kept in NERV's queue store runs; a queue
// with no store batch shows its first batch as planned (queued, waiting), never Running.
test("F-181-T03, B-334: a queue's store batch runs; a queue with none plans its first batch; the refills queue", () => {
  const nodes = Array.from({ length: 25 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const current = new Map([[1, nodes.slice(0, 10).map((n) => ({ step: n.id, state: 'open' }))]]);
  const plan = riverPlan(nodes, { queues: 2, current });
  assert.deepEqual(
    plan.map((b) => [b.id, b.queue, b.round, b.zone, b.status, b.steps.length]),
    [
      ['q1-b1', 1, 1, 'running', 'running', 10],
      ['q2-b1', 2, 1, 'queued', 'waiting', 10],
      ['q1-b2', 1, 2, 'queued', 'waiting', 5],
    ],
  );
  assert.deepEqual(steps(plan[0]!).slice(0, 2), ['S00', 'S01']);
  assert.deepEqual(steps(plan[1]!).slice(0, 1), ['S10']);
  // The step the queue starts next is marked.
  assert.deepEqual(
    plan[0]!.steps.filter((s) => s.next).map((s) => s.id),
    ['alpha:S00'],
  );
  assert.equal(plan[2]!.steps.filter((s) => s.next).length, 0);
});

// B-434-T01 (owner 2026-12-16, "i stopped queue c and queue b disappeared?"): the river drops the stopped queues by
// number, not the last ones: with A and C stopped of three, Queue B keeps its running batch; the forecast counts one.
test('B-434: with queues A and C stopped, Q-02 shows its running batch and the forecast counts one queue', () => {
  const nodes = Array.from({ length: 25 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const current = new Map([[2, nodes.slice(0, 10).map((n) => ({ step: n.id, state: 'open' }))]]);
  const controls: QueueControlState[] = [
    { queue: 1, control: 'stopped' },
    { queue: 3, control: 'stopped' },
  ];
  assert.equal(forecastQueues(3, controls), 1);
  const plan = riverPlan(nodes, { queues: 3, controls, current });
  assert.deepEqual(
    plan.map((b) => [b.id, b.queue, b.status]),
    [
      ['q2-b1', 2, 'running'],
      ['q2-b2', 2, 'waiting'],
      ['q2-b3', 2, 'waiting'],
    ],
  );
  assert.deepEqual(steps(plan[0]!).slice(0, 2), ['S00', 'S01']);
  // A paused queue stays drawn.
  const paused = riverPlan(nodes, { queues: 3, controls: [{ queue: 1, control: 'paused' }], current });
  assert.deepEqual([...new Set(paused.map((b) => b.queue))], [1, 2, 3]);
});

// F-238-T11 (review of #2494): a line and "waits on" only where work is still waited for.
test('F-238-T11: a batch and a pool step wait on no step that is done, also one done in a running batch', () => {
  const nodes = Array.from({ length: 24 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const on = (n: number, ...needs: number[]) =>
    Object.assign(nodes[n]!, { state: 'locked', dependsOn: needs.map((i) => nodes[i]!.id) });
  on(20, 2);
  on(21, 2, 3);
  const current = new Map([
    [1, nodes.slice(0, 10).map((n, i) => ({ step: n.id, state: i === 2 ? 'done' : 'open' }))],
    [2, nodes.slice(10, 20).map((n) => ({ step: n.id, state: 'open' }))],
  ]) as ReadonlyMap<number, { step: string; state: 'done' | 'open' }[]>;
  const holding = (n: number) =>
    riverPlan(nodes, { queues: 2, current }).find((b) => b.steps.some((s) => s.id === nodes[n]!.id))!;
  assert.deepEqual(
    holding(21).needs.map((n) => [n.step, n.needs, n.batch]),
    [['alpha:S21', 'alpha:S03', 'q1-b1']],
  );
  assert.deepEqual(holding(21).dependsOn, ['q1-b1']);
  on(21, 2);
  assert.deepEqual(holding(21).dependsOn, [], 'the one step needed is done');
  on(21, 2, 3);
  const first = riverPlan(nodes, { queues: 2, current }).filter((b) => b.round === 1);
  const pool = riverPool(nodes, first, [], 0, []).groups.flatMap((g) => g.steps);
  const step = (n: number) => pool.find((s) => s.id === nodes[n]!.id)!;
  assert.deepEqual(step(20).dependsOn, []);
  assert.deepEqual(step(21).dependsOn, ['q1-b1']);
  assert.deepEqual(step(21).needs, [{ step: 'alpha:S21', needs: 'alpha:S03', batch: 'q1-b1' }]);
});

// B-334-T01: with no store batch, the first batch is planned (queued), never Running.
test('F-181-T03, B-334: a later batch takes the steps whose prerequisites an earlier batch finishes, and says so', () => {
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
      ['q1-b1', 'queued', ['A'], []],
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

// B-334-T01 changes B-294's river expectation on purpose (owner 2026-12-11): a step awaiting verification shows only on
// the store batch that holds it, never as next; planned batches leave it out, as the freeze does since B-323.
test('B-294, B-334: a merged step shows only on the store batch that holds it, never as next nor in a planned batch', () => {
  const nodes = [
    node('MERGED', { placement: 1, status: 'implemented' }),
    node('WORK', { placement: 2 }),
    node('LATE', { placement: 3, status: 'implemented' }),
    node('MORE', { placement: 4 }),
  ];
  const current = new Map([
    [
      1,
      [
        { step: 'alpha:MERGED', state: 'open' },
        { step: 'alpha:WORK', state: 'open' },
      ],
    ],
  ]);
  const [kept, planned, ...rest] = riverPlan(nodes, { queues: 2, current });
  assert.deepEqual(
    kept!.steps.map((s) => [s.id, s.next, s.verify]),
    [
      ['alpha:MERGED', false, true],
      ['alpha:WORK', true, false],
    ],
  );
  assert.deepEqual(steps(planned!), ['MORE'], 'a planned batch holds only work left');
  assert.equal(planned!.done, 0);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    riverPlan(nodes, { queues: 1 }).map((b) => steps(b)),
    [['WORK', 'MORE']],
    'with no store batch, no planned batch holds a step awaiting verification',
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

// B-334-T01: a step awaiting verification shows on the store batch that holds it and in no planned batch, so a store
// batch still holding one runs on; only a batch whose steps are all done (or skipped) is replaced.
test('F-181-T07, B-334: a kept batch with only done steps left is replaced by the batch frozen now', () => {
  const nodes = [node('A', { placement: 0, state: 'done', status: 'closed' }), node('B', { placement: 1 })];
  const [b1] = riverPlan(nodes, { queues: 1, current: new Map([[1, [{ step: 'alpha:A', state: 'done' }]]]) });
  assert.deepEqual(steps(b1!), ['B']);
  assert.equal(b1!.done, 0);
});

test('B-334: a store batch holding only steps awaiting verification runs on, so no to-verify step vanishes', () => {
  const nodes = [
    node('A', { placement: 0, state: 'done', status: 'closed' }),
    node('M', { placement: 1, status: 'implemented' }),
    node('B', { placement: 2 }),
  ];
  const current = new Map([
    [
      1,
      [
        { step: 'alpha:A', state: 'done' },
        { step: 'alpha:M', state: 'open' },
      ],
    ],
  ]);
  const [b1, b2] = riverPlan(nodes, { queues: 1, current });
  assert.equal(b1!.status, 'running');
  assert.deepEqual(
    b1!.steps.map((s) => [s.id, s.verify, s.next]),
    [
      ['alpha:A', false, false],
      ['alpha:M', true, false],
    ],
  );
  assert.deepEqual(steps(b2!), ['B']);
});

// F-185-T16: a skipped step is never next in the batch that skipped it; it goes first into its queue's next batch.
test("B-330, F-185-T16: a skipped step is never next; it goes first into its queue's next batch", () => {
  const nodes = [
    node('W', { placement: 0 }),
    node('M1', { placement: 1, status: 'implemented' }),
    node('X', { placement: 2 }),
    node('Y', { placement: 3 }),
  ];
  const current = new Map([
    [
      1,
      [
        { step: 'alpha:W', state: 'skipped' },
        { step: 'alpha:M1', state: 'open' },
        { step: 'alpha:X', state: 'open' },
      ],
    ],
  ]);
  const [b1, b2] = riverPlan(nodes, { queues: 1, current });
  assert.equal(b1!.steps.find((s) => s.next)?.id, 'alpha:X');
  assert.deepEqual(steps(b2!), ['W', 'Y']);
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

test("F-181-T16: a kept batch's owner step is marked the owner's, an agent step waiting on an open owner step waits on you", () => {
  const nodes = [
    node('O', { placement: 0, ownerKind: 'check', agentHours: 0, ownerHours: 0.5 }),
    node('A', { placement: 1, state: 'locked', agentReady: false, dependsOn: ['alpha:O'] }),
    node('D', { placement: 2, state: 'done', status: 'closed', ownerKind: 'check' }),
    node('B', { placement: 3, dependsOn: ['alpha:D'] }),
  ];
  const current = new Map([[1, ['O', 'A', 'D', 'B'].map((id) => ({ step: 'alpha:' + id, state: 'open' }))]]);
  const [b1] = riverPlan(nodes, { queues: 1, current });
  assert.deepEqual(
    b1!.steps.map((s) => [s.id.split(':')[1], s.owner, s.waitsOnOwner]),
    [
      ['O', true, false],
      ['A', false, true],
      ['D', true, false],
      ['B', false, false],
    ],
    'a done owner step is waited on by nobody',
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

// B-330-T01 (owner 2026-12-11, a pasted Q1·1 card): a running batch says since when it runs, its frozen time, never a
// forecast date; a skipped step moves on and is not work left in it.
test('B-330: a store batch runs since its frozen time; skipped and done steps count no hours left', () => {
  const nodes = [
    node('A', { placement: 0, agentHours: 1 }),
    node('B', { placement: 1, agentHours: 2.5 }),
    node('C', { placement: 2, agentHours: 3 }),
    node('D', { placement: 3, agentHours: 4 }),
  ];
  const current = new Map([
    [
      1,
      [
        { step: 'alpha:A', state: 'done' },
        { step: 'alpha:B', state: 'skipped' },
        { step: 'alpha:C', state: 'open' },
      ],
    ],
  ]);
  const frozen = new Map([[1, Date.UTC(2026, 11, 11, 18, 48)]]);
  const starts = new Map([['alpha:C', Date.UTC(2026, 11, 13, 22, 6)]]);
  const [b1, b2] = riverPlan(nodes, { queues: 1, current, frozen, starts });
  assert.equal(b1!.hoursLeft, 3, 'only the open step: the skipped one moves on');
  assert.equal(b1!.done, 1);
  assert.equal(b1!.since, Date.UTC(2026, 11, 11, 18, 48));
  assert.equal(b2!.since, null, 'a planned batch has no since');
  // Once its last open step is done, the skipped one keeps no batch running.
  const finished = new Map([[1, current.get(1)!.map((s) => ({ ...s, state: s.state === 'open' ? 'done' : s.state }))]]);
  assert.equal(riverPlan(nodes, { queues: 1, current: finished, frozen })[0]!.since, null);
});

// F-181-T14 (river v2, owner 2026-12-11: the future is a flow): the work in no batch, in Workshop order, under
// estimate labels from the forecast, owner steps among them; later groups fold to a count; milestones where the
// forecast places an area's or a feature's last landing; parked steps leave the pool.
test('F-181-T14: the pool holds the open steps in no batch, grouped by their forecast start, in Workshop order', () => {
  const now = new Date(2026, 11, 12, 20, 0).getTime();
  const at = (days: number, hour: number) => new Date(2026, 11, 12 + days, hour, 0).getTime();
  const nodes = [
    node('B1', { placement: 1 }),
    node('P2', { placement: 3, area: 'river', parent: 'F-001' }),
    node('P1', { placement: 2, area: 'river', parent: 'F-001', dependsOn: ['alpha:B1'] }),
    node('O1', { placement: 4, lane: 'owner', ownerKind: 'decision', agentHours: null, ownerHours: 1 }),
    node('D1', { placement: 5, dependsOn: ['alpha:P1'] }),
    node('W1', { placement: 6 }),
    node('L1', { placement: 7 }),
    node('N1', { placement: 8 }),
    node('K1', { placement: 9 }),
    node('X1', { placement: 10, state: 'done', status: 'closed' }),
    node('V1', { placement: 11, status: 'implemented' }),
    node('Z1', { placement: 12, block: { kind: 'owner', id: 'alpha:O1' } as WorkGraphNode['block'] }),
  ];
  const plan = [{ id: 'q1-b1', steps: [{ id: 'alpha:B1' }] }];
  const items = [
    { id: 'alpha:B1', start: at(0, 20), workEnd: at(0, 22) },
    { id: 'alpha:P1', start: at(0, 22), workEnd: at(1, 1) },
    { id: 'alpha:P2', start: at(0, 23), workEnd: at(1, 2) },
    { id: 'alpha:O1', start: at(1, 19), workEnd: at(1, 20) },
    { id: 'alpha:D1', start: at(3, 9), workEnd: at(3, 12) },
    { id: 'alpha:W1', start: at(8, 9), workEnd: at(8, 12) },
    { id: 'alpha:L1', start: at(20, 9), workEnd: at(20, 12) },
  ];
  const pool = riverPool(nodes, plan, items, now, ['alpha:K1']);
  assert.deepEqual(
    pool.groups.map((g) => [g.id, g.bucket, g.at, g.day, g.folded, g.steps.map((s) => s.id.split(':')[1])]),
    [
      ['today', 'today', at(0, 22), '2026-12-12', false, ['P1', 'P2']],
      ['tomorrow', 'tomorrow', at(1, 19), '2026-12-13', false, ['O1']],
      ['day-2026-12-15', 'day', at(3, 9), '2026-12-15', false, ['D1']],
      ['next-week', 'next-week', at(8, 9), null, true, ['W1']],
      // No forecast start: later, with the far future.
      ['later', 'later', at(20, 9), null, true, ['L1', 'N1']],
    ],
  );
  const step = (id: string) => pool.groups.flatMap((g) => g.steps).find((s) => s.id === 'alpha:' + id)!;
  // A line to a pool step starts at the batch or the pool step it needs.
  assert.deepEqual(step('P1').dependsOn, ['q1-b1']);
  assert.deepEqual(step('D1').dependsOn, ['alpha:P1']);
  assert.equal(step('O1').owner, true);
  assert.equal(step('P1').owner, false);
  assert.deepEqual(pool.parked, ['alpha:K1']);
});

test('F-181-T14: a milestone sits under the group where its area or feature lands last; misc areas get none', () => {
  const now = new Date(2026, 11, 12, 20, 0).getTime();
  const at = (days: number, hour: number) => new Date(2026, 11, 12 + days, hour, 0).getTime();
  const nodes = [
    node('P1', { placement: 1, area: 'river', parent: 'F-001' }),
    node('P2', { placement: 2, area: 'river', parent: 'F-002' }),
    node('M1', { placement: 3, parent: 'F-003' }),
  ];
  const items = [
    { id: 'alpha:P1', start: at(0, 21), workEnd: at(1, 2) },
    { id: 'alpha:P2', start: at(3, 9), workEnd: at(9, 12) },
    { id: 'alpha:M1', start: at(0, 21), workEnd: at(5, 12) },
  ];
  const pool = riverPool(nodes, [], items, now, []);
  assert.deepEqual(
    pool.milestones.map((m) => [m.id, m.kind, m.ref, m.at, m.group]),
    // After the pool's last group: that group closes it. F-181-T44 (owner rule, F-181-T36): these one-step features
    // draw no milestone any more.
    [['area alpha:river', 'area', 'alpha:river', at(9, 12), 'day-2026-12-15']],
  );
});

// F-181-T44 (owner rule, F-181-T36, 2026-12-14 option 1): the future draws a milestone for each area whose open steps
// all land and for each feature with at least MILESTONE_FEATURE_STEPS (5) open steps; smaller features draw none.
test('F-181-T44: milestones for areas and for features with at least 5 open steps; small features draw none', () => {
  const now = new Date(2026, 11, 12, 20, 0).getTime();
  const at = (days: number, hour: number) => new Date(2026, 11, 12 + days, hour, 0).getTime();
  const big = ['G1', 'G2', 'G3', 'G4', 'G5'];
  const nodes = [
    node('S1', { placement: 1, area: 'river', parent: 'F-001' }),
    node('S2', { placement: 2, area: 'river', parent: 'F-001' }),
    node('S3', { placement: 3, parent: 'F-002' }),
    // Four open steps and a done one: still a small feature.
    ...['T1', 'T2', 'T3', 'T4'].map((id, i) => node(id, { placement: 4 + i, parent: 'F-003' })),
    node('T5', { placement: 8, parent: 'F-003', state: 'done', status: 'closed' }),
    ...big.map((id, i) => node(id, { placement: 10 + i, parent: 'F-009' })),
  ];
  const items = [
    { id: 'alpha:S1', start: at(0, 21), workEnd: at(0, 22) },
    { id: 'alpha:S2', start: at(0, 22), workEnd: at(1, 2) },
    { id: 'alpha:S3', start: at(0, 22), workEnd: at(1, 3) },
    ...['T1', 'T2', 'T3', 'T4'].map((id, i) => ({ id: 'alpha:' + id, start: at(1, 9 + i), workEnd: at(1, 10 + i) })),
    ...big.map((id, i) => ({ id: 'alpha:' + id, start: at(3, 9 + i), workEnd: at(3, 10 + i) })),
  ];
  assert.equal(MILESTONE_FEATURE_STEPS, 5);
  assert.deepEqual(
    riverPool(nodes, [], items, now, []).milestones.map((m) => [m.id, m.at]),
    [
      ['area alpha:river', at(1, 2)],
      ['feature alpha:F-009', at(3, 14)],
    ],
  );
});

// F-181-T28 (owner 2026-12-12, "river, future days and milestone expandable"): a milestone carries the pool steps it
// waits on (its area's or feature's open steps in no batch), in Workshop order, so bx-river unfolds it into their chips.
test('F-181-T28: a milestone carries the pool steps it waits on, in Workshop order; a batch step is not one', () => {
  const now = new Date(2026, 11, 12, 20, 0).getTime();
  const at = (days: number, hour: number) => new Date(2026, 11, 12 + days, hour, 0).getTime();
  const nodes = [
    node('B1', { placement: 1, area: 'river', parent: 'F-001' }),
    node('P2', { placement: 3, area: 'river', parent: 'F-002' }),
    node('P1', { placement: 2, area: 'river', parent: 'F-001' }),
  ];
  const items = [
    { id: 'alpha:B1', start: at(0, 20), workEnd: at(0, 22) },
    { id: 'alpha:P1', start: at(0, 22), workEnd: at(1, 1) },
    { id: 'alpha:P2', start: at(0, 23), workEnd: at(1, 2) },
  ];
  const pool = riverPool(nodes, [{ id: 'q1-b1', steps: [{ id: 'alpha:B1' }] }], items, now, []);
  assert.deepEqual(
    pool.milestones.map((m) => [m.id, m.steps]),
    // F-181-T44 (owner rule, F-181-T36): the small features F-001 and F-002 draw no milestone.
    [['area alpha:river', ['alpha:P1', 'alpha:P2']]],
  );
});

// B-351 (owner 2026-12-13: "day-week.. menu does nothing"): the pool regroups: Day by day
// (today, tomorrow, each day, next week, later), Week by week, Month by calendar month, All in one group (F-238-T09,
// owner 2026-12-22: no 3 and 6 months); a step with no forecast start stays under later; milestones follow.
test('B-351: the pool groups by day, week, month or all, from days to one group', () => {
  const now = new Date(2026, 11, 13, 10, 0).getTime();
  const at = (days: number) => new Date(2026, 11, 13 + days, 12, 0).getTime();
  const days = [0, 1, 3, 9, 20, 40, 100, 200];
  const nodes = [
    ...days.map((_, i) => node(`P${i}`, { placement: i, parent: 'F-001' })),
    node('N1', { placement: 99 }),
  ];
  const items = days.map((d, i) => ({ id: `alpha:P${i}`, start: at(d), workEnd: at(d) + 3_600_000 }));
  const ids = (by: Parameters<typeof riverPool>[5]) =>
    riverPool(nodes, [], items, now, [], by).groups.map((g) => [g.id, g.steps.length]);
  assert.deepEqual(ids('day'), [
    ['today', 1],
    ['tomorrow', 1],
    ['day-2026-12-16', 1],
    ['next-week', 1],
    ['later', 5],
  ]);
  assert.deepEqual(ids(undefined), ids('day'));
  assert.deepEqual(ids('week'), [
    ['week-2026-12-13', 3],
    ['week-2026-12-20', 1],
    ['week-2026-12-27', 1],
    ['week-2027-01-17', 1],
    ['week-2027-03-21', 1],
    ['week-2027-06-27', 1],
    ['later', 1],
  ]);
  assert.deepEqual(ids('month'), [
    ['month-2026-12', 4],
    ['month-2027-01', 2],
    ['month-2027-03', 1],
    ['month-2027-07', 1],
    ['later', 1],
  ]);
  assert.deepEqual(ids('all'), [
    ['all', 8],
    ['later', 1],
  ]);
  const month = riverPool(nodes, [], items, now, [], 'month');
  assert.deepEqual(
    month.groups.map((g) => [g.bucket, g.day, g.until]),
    [
      ['month', '2026-12-01', '2026-12-31'],
      ['month', '2027-01-01', '2027-01-31'],
      ['month', '2027-03-01', '2027-03-31'],
      ['month', '2027-07-01', '2027-07-31'],
      ['later', null, null],
    ],
  );
  // The milestone of F-001 lands with its last step, in July: under July's group.
  assert.deepEqual(
    month.milestones.map((m) => [m.id, m.group]),
    [['feature alpha:F-001', 'month-2027-07']],
  );
});

// B-435-T03 (seen 2026-12-16 on NERV-01): a collapsed day of the unbatched list still drew its milestone rows.
test("B-435-T03: the pool draws only an open group's milestones at Day and Week; the wider ones keep them all", () => {
  const groups = [
    { id: 'today', folded: false },
    { id: 'next-week', folded: true },
  ];
  const ms = [
    { id: 'a', group: 'today' },
    { id: 'b', group: 'next-week' },
  ];
  const ids = (list: { id: string }[]) => list.map((m) => m.id);
  assert.deepEqual(ids(openMilestones(ms, groups, null, 'day')), ['a']);
  assert.deepEqual(ids(openMilestones(ms, groups, ['next-week'], 'week')), ['b']);
  assert.deepEqual(ids(openMilestones(ms, groups, [], 'month')), ['a', 'b']);
});

// B-368-T01 (owner 2026-12-13, "i think i still dont see situation real time"): a store batch whose steps are all
// done or skipped is finished, even before its sweep: it stays where it ran (the sweep is still to write) but reads
// Finished, never Running; a step still open in the store (B-334) keeps it running.
test('B-368: a store batch with every step done or skipped reads finished before its sweep', () => {
  const nodes = [
    node('A', { placement: 0, status: 'implemented' }),
    node('B', { placement: 1 }),
    node('C', { placement: 2, state: 'done', status: 'closed' }),
    node('D', { placement: 3 }),
  ];
  const finished = new Map([
    [
      1,
      [
        { step: 'alpha:A', state: 'done' },
        { step: 'alpha:B', state: 'skipped' },
        { step: 'alpha:C', state: 'open' },
      ],
    ],
  ]);
  const [b1] = riverPlan(nodes, { queues: 1, current: finished });
  assert.deepEqual([b1!.id, b1!.zone, b1!.status], ['q1-b1', 'running', 'done']);
  const open = new Map([[1, [...finished.get(1)!.slice(0, 2), { step: 'alpha:D', state: 'open' }]]]);
  assert.equal(riverPlan(nodes, { queues: 1, current: open })[0]!.status, 'running');
});

test('F-181-T31: each past batch goes under the landed train that carried most of its PRs, else under its day', () => {
  const batch = (queue: number, n: number, prs: (number | null)[], repo = 'alpha') => ({
    queue,
    batch: n,
    ended: '2030-01-07T09:00:00.000Z',
    steps: prs.map((pr, i) => ({ step: `${repo}:F-00${n}-T0${i + 1}`, state: pr === null ? 'skipped' : 'done', pr })),
  });
  const trains = [
    { repo: 'alpha', number: 71, members: [12, 13], landed: true },
    { repo: 'alpha', number: 72, members: [14], landed: true },
    { repo: 'beta', number: 9, members: [15], landed: true },
    // Still landing: a batch whose PR it carries is not under it yet.
    { repo: 'alpha', number: 78, members: [16], landed: false },
  ];
  const past = riverPast(
    [
      batch(1, 3, [12, 13, 14]),
      batch(2, 4, [14, null]),
      batch(1, 5, [15]),
      batch(2, 6, [15], 'beta'),
      batch(1, 7, [16]),
      batch(3, 2, [12]),
    ],
    trains,
    2,
  );
  assert.deepEqual(
    past.map((b) => [b.id, b.queue, b.batch, b.train, b.done, b.total]),
    [
      ['q1-p3', 1, 3, 'alpha#71', 3, 3],
      ['q2-p4', 2, 4, 'alpha#72', 1, 2],
      // PR 15 is beta's: an alpha step's PR of that number is not in it.
      ['q1-p5', 1, 5, null, 1, 1],
      ['q2-p6', 2, 6, 'beta#9', 1, 1],
      ['q1-p7', 1, 7, null, 1, 1],
    ],
  );
  assert.deepEqual(past[1]!.steps, [
    // F-185-T19: a skipped step carries its reason (none given here), any other step none.
    { id: 'alpha:F-004-T01', state: 'done', reason: null },
    { id: 'alpha:F-004-T02', state: 'skipped', reason: null },
  ]);
  assert.equal(past[0]!.ended, Date.parse('2030-01-07T09:00:00.000Z'));
});

test("F-181-T43: a kept batch's steps follow from now in its order: the running step ends at now plus its hours, the next after it", () => {
  const H = 3_600_000;
  const now = Date.parse('2030-01-07T22:30:00Z');
  const nodes = [
    node('S00', { placement: 0, remainingHours: 1 }),
    node('S01', { placement: 1, remainingHours: 1.5 }),
    node('S02', { placement: 2, remainingHours: 1 }),
    node('S03', { placement: 3, remainingHours: null, agentHours: 0.5 }),
    node('S04', { placement: 4, remainingHours: 2 }),
    node('S05', { placement: 5, remainingHours: 3 }),
    node('S06', { placement: 6, remainingHours: 1 }),
  ];
  const kept = (ids: string[]) => ids.map((s) => ({ step: 'alpha:' + s, state: s === 'S00' ? 'done' : 'open' }));
  // Queue 1 keeps S00 (done) to S03; its next batch takes the rest.
  const current = new Map([[1, kept(['S00', 'S01', 'S02', 'S03'])]]);
  const plan = riverPlan(nodes, { queues: 1, rounds: 2, current });
  // The agent runs S02 now: it goes first, then S01 and S03 in the batch's order; the next batch of queue 1 after them.
  const times = riverTimes(plan, new Map([['q1-b1', 'alpha:S02']]), now);
  const at = (id: string) => {
    const t = times.steps.get('alpha:' + id);
    return t && [(t.start - now) / H, (t.end - now) / H];
  };
  assert.deepEqual(at('S02'), [0, 1]);
  assert.deepEqual(at('S01'), [1, 2.5]);
  assert.deepEqual(at('S03'), [2.5, 3]);
  assert.equal(at('S00'), undefined, 'a done step has no time');
  const next = plan.find((b) => b.queue === 1 && b.round === 2);
  assert.ok(next, 'Q-01 has a next batch');
  assert.equal(times.starts.get(next.id), now + 3 * H);
  assert.deepEqual(at(next.steps[0]!.id.split(':')[1]!), [3, 3 + next.steps[0]!.hours!]);
  // A queue with no kept batch is not timed here: the forecast's times stay.
  const two = riverPlan(nodes, { queues: 2, rounds: 2, current });
  const twoTimes = riverTimes(two, new Map(), now);
  assert.ok(two.some((x) => x.queue === 2));
  for (const b of two.filter((x) => x.queue === 2)) {
    assert.equal(twoTimes.starts.has(b.id), false);
    for (const s of b.steps) assert.equal(twoTimes.steps.has(s.id), false);
  }
  // No step running yet: the first open step starts now.
  assert.deepEqual(
    [riverTimes(plan, new Map(), now).steps.get('alpha:S01')].map((t) => t && [(t.start - now) / H, (t.end - now) / H]),
    [[0, 1.5]],
  );
  // Within the queue's run: a step that would start at or after its end gets no time, nor does anything after it.
  const ended = riverTimes(plan, new Map([['q1-b1', 'alpha:S02']]), now, new Map([[1, now + 2.5 * H]]));
  assert.deepEqual(
    ['S02', 'S01', 'S03'].map((s) => ended.steps.has('alpha:' + s)),
    [true, true, false],
  );
  assert.equal(ended.starts.has(next.id), false);
});

test("B-505-T01: a batch's own end includes its PRs' landing (the repository's measured landing hours), and the queue's next batch starts then", () => {
  const H = 3_600_000;
  const now = Date.parse('2030-01-07T22:30:00Z');
  const nodes = [
    node('S01', { placement: 1, remainingHours: 1 }),
    node('S02', { placement: 2, remainingHours: 1 }),
    node('S03', { placement: 3, remainingHours: 2 }),
  ];
  const current = new Map([[1, ['S01', 'S02'].map((s) => ({ step: 'alpha:' + s, state: 'open' }))]]);
  const plan = riverPlan(nodes, { queues: 1, rounds: 2, current });
  const next = plan.find((b) => b.queue === 1 && b.round === 2)!;
  const landing = new Map([['alpha', 0.5]]);
  const times = riverTimes(plan, new Map(), now, new Map(), { landing });
  // Steps end at 2 h; the batch's own end is when its PRs land, 2.5 h; the next batch starts then, not at 2 h.
  assert.equal(times.ends.get('q1-b1'), now + 2.5 * H);
  assert.equal(times.starts.get(next.id), now + 2.5 * H);
  assert.equal(times.steps.get('alpha:S03')!.start, now + 2.5 * H);
  // Without a measured landing time the batch ends with its last step.
  const bare = riverTimes(plan, new Map(), now);
  assert.equal(bare.ends.get('q1-b1'), now + 2 * H);
  assert.equal(bare.starts.get(next.id), now + 2 * H);
});

test("B-505-T01: a known wait from GET /api/queues/health (PR limit, repository lock) moves the queue's times to the first in-flight train's expected merge", () => {
  const H = 3_600_000;
  const now = Date.parse('2030-01-07T22:30:00Z');
  const hours = (repo: string) => repoLanding(repo, { alpha: 1, beta: null }, 2);
  const trains = [
    { repo: 'alpha', landed: false, startedAt: new Date(now - 0.25 * H).toISOString() },
    { repo: 'beta', landed: false, startedAt: new Date(now).toISOString() },
    { repo: 'alpha', landed: true, startedAt: new Date(now - 5 * H).toISOString() },
  ];
  const health = [
    { queue: 1, state: 'waiting' as const, causes: ['pr-limit' as const] },
    { queue: 2, state: 'idle' as const, causes: ['repo-held' as const] },
    { queue: 3, state: 'waiting' as const, causes: ['owner' as const] },
    { queue: 4, state: 'working' as const, causes: [] },
  ];
  const holds = knownWaitEnds(health, trains, hours, now);
  // alpha lands 0.75 h from now (its own median), beta 2 h (the overall median): the first merge frees the queue.
  assert.deepEqual(
    [...holds],
    [
      [1, now + 0.75 * H],
      [2, now + 0.75 * H],
    ],
  );
  // No in-flight train: the end is not known, so nothing is added.
  assert.equal(knownWaitEnds(health, [], hours, now).size, 0);
  const nodes = [node('S01', { placement: 1, remainingHours: 1 })];
  const current = new Map([[1, [{ step: 'alpha:S01', state: 'open' }]]]);
  const plan = riverPlan(nodes, { queues: 1, rounds: 1, current });
  const held = riverTimes(plan, new Map(), now, new Map(), { holds });
  assert.equal(held.steps.get('alpha:S01')!.start, now + 0.75 * H);
  assert.equal(held.ends.get('q1-b1'), now + 1.75 * H);
});

test('B-505-T02: a drained queue has no known end: the River times none of its batches, others keep theirs', () => {
  const H = 3_600_000;
  const now = Date.parse('2030-01-07T22:30:00Z');
  const health = [
    { queue: 1, noEnd: 'drain' as const },
    { queue: 2, noEnd: 'drain' as const },
    { queue: 3, noEnd: null },
    { queue: 4 },
  ];
  assert.deepEqual([...unknownWaitQueues(health)], [1, 2]);
  const nodes = [
    node('S01', { placement: 1, remainingHours: 1 }),
    node('S02', { placement: 2, remainingHours: 1 }),
    node('S03', { placement: 3, remainingHours: 1 }),
  ];
  const current = new Map([
    [1, [{ step: 'alpha:S01', state: 'open' }]],
    [2, [{ step: 'alpha:S02', state: 'open' }]],
    [3, [{ step: 'alpha:S03', state: 'open' }]],
  ]);
  const plan = riverPlan(nodes, { queues: 3, rounds: 2, current });
  const times = riverTimes(plan, new Map(), now, new Map(), { unknown: unknownWaitQueues(health) });
  assert.equal(times.steps.has('alpha:S01'), false);
  assert.equal(times.steps.has('alpha:S02'), false);
  assert.equal(times.steps.get('alpha:S03')!.start, now);
  assert.equal(times.ends.get('q3-b1'), now + H);
  assert.equal(
    plan.filter((b) => b.queue <= 2).every((b) => !times.starts.has(b.id) && !times.ends.has(b.id)),
    true,
  );
});

test("B-505-T01: a repository's landing hours are its own median, else the overall one; none read is null", () => {
  assert.equal(repoLanding('alpha', { alpha: 1.5 }, 2), 1.5);
  assert.equal(repoLanding('beta', { alpha: 1.5, beta: null }, 2), 2);
  assert.equal(repoLanding('beta', undefined, null), null);
  assert.equal(repoLanding('beta', undefined, undefined), null);
});

test("F-181-T40: a batch's step carries its kind of work, null when the index gives none", () => {
  const nodes = [node('C', { placement: 0, category: 'docs' }), node('N', { placement: 1 })];
  const [b1] = riverPlan(nodes, { queues: 1 });
  assert.deepEqual(
    b1!.steps.map((s) => [s.id, s.category]),
    [
      ['alpha:C', 'docs'],
      ['alpha:N', null],
    ],
  );
});

test('F-185-T19: a skipped step links to the next batch of its queue that took it, which says where it came from and why', () => {
  const b = (id: string, queue: number, batch: number, steps: [string, string, string?][]) => ({
    id,
    queue,
    batch,
    steps: steps.map(([step, state, note]) => ({ step, state, note: note ?? null })),
  });
  const carries = riverCarries([
    b('q1-p6', 1, 6, [
      ['alpha:S01', 'done'],
      ['alpha:S02', 'skipped', 'waits on a design'],
      ['alpha:S03', 'skipped', 'flaky test'],
    ]),
    b('q1-p7', 1, 7, [
      ['alpha:S02', 'skipped', 'needs a decision'],
      ['alpha:S04', 'done'],
    ]),
    // Queue 2's batch 7 holds S03, but it is another queue's: no link.
    b('q2-b1', 2, 7, [['alpha:S03', 'open']]),
    b('q1-b1', 1, 8, [['alpha:S05', 'open']]),
  ]);
  assert.deepEqual(Object.fromEntries([...carries].map(([id, m]) => [id, Object.fromEntries(m)])), {
    'q1-p6': { 'alpha:S02': { to: 'q1-p7' } },
    'q1-p7': { 'alpha:S02': { from: { batch: 'q1-p6', reason: 'waits on a design' } } },
  });
});

// B-435-T02 (seen 2026-12-16 on NERV-01): the river named queue 2's batch 18 "B·1" and drew it Running after its queue
// closed it, its skipped steps as open ticks, a done step as next and a skipped one on the next-step line.
test("B-435-T02: a batch shows its queue's own number; a closed batch leaves its lane and hands on its skipped steps", () => {
  const nodes = Array.from({ length: 30 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const id = (i: number) => nodes[i]!.id;
  const current = new Map([
    [
      1,
      [
        { step: id(0), state: 'done' },
        { step: id(1), state: 'skipped', note: 'needs a part' },
        { step: id(2), state: 'open' },
      ],
    ],
  ]);
  const closed = new Map([
    [
      2,
      {
        steps: [
          { step: id(10), state: 'done' },
          { step: id(11), state: 'skipped', note: 'later' },
          { step: id(12), state: 'skipped', note: 'again' },
        ],
        // Batch 17 skipped S12 (skipped again in 18) and S04 (not skipped in 18).
        before: [id(12), id(4)],
      },
    ],
  ]);
  const numbers = new Map([
    [1, 22],
    [2, 18],
  ]);
  const plan = riverPlan(nodes, { queues: 2, current, closed, numbers, rounds: 2 });
  assert.deepEqual(
    plan.map((b) => [b.id, b.number, b.zone]),
    [
      ['q1-b1', 22, 'running'],
      ['q2-b1', 19, 'queued'],
      ['q1-b2', 23, 'queued'],
      ['q2-b2', 20, 'queued'],
    ],
  );
  const [a, b] = plan;
  // The store's skipped step is skipped with its reason; the done one is never next; the open one is.
  assert.deepEqual(
    a!.steps.map((s) => [s.id.split(':')[1], s.done, s.skipped, s.reason, s.next]),
    [
      ['S00', true, false, null, false],
      ['S01', false, true, 'needs a part', false],
      ['S02', false, false, null, true],
    ],
  );
  // Queue 2's next batch takes its skipped step first (not the one skipped twice), never its done step.
  // Re-review of #1878: as QueueStore.next, queue 2's own freeze takes S04, which its batch before skipped but its
  // last batch did not.
  assert.deepEqual(steps(b!).slice(0, 3), ['S11', 'S03', 'S04']);
  // Review of #1878: as QueueStore.next, the step skipped twice is held for the next freeze only; the done one for good.
  assert.ok(!plan.some((x) => steps(x).includes('S10')));
  assert.ok(!plan.filter((x) => x.round === 1).some((x) => steps(x).includes('S12')));
  // Re-review of #1878: queue 2's batch 18 is the batch before its next one, so its skips stay held from queue 1's
  // round 2 too; only queue 2's own freeze after that may take S12.
  assert.ok(steps(plan.find((x) => x.id === 'q2-b2')!).includes('S12'));
  assert.ok(!steps(plan.find((x) => x.id === 'q1-b2')!).includes('S12'));
  // B-435-T01: a skipped step whose prerequisite is not done is not carried; a stopped queue's skips are free.
  const waits = nodes.map((n, i) => (i === 11 ? { ...n, dependsOn: [id(29)] } : n));
  assert.deepEqual(steps(riverPlan(waits, { queues: 2, current, closed, numbers, rounds: 1 })[1]!).slice(0, 1), [
    'S03',
  ]);
  const controls = [{ queue: 2, control: 'stopped' as const }];
  const free = riverPlan(nodes, { queues: 2, current, closed, numbers, rounds: 2, controls });
  assert.ok(!free.some((x) => x.queue === 2));
  assert.ok(steps(free[1]!).includes('S11'), 'Q-01 may take the stopped Q-02 skip');
  assert.ok(!steps(free[1]!).includes('S10'), 'a done step is never work again');
  // Times leave the skipped step out of its batch: the open one starts now (the skipped one waits in the next batch).
  const times = riverTimes(plan, new Map(), 0);
  assert.equal(times.steps.get(id(2))?.start, 0);
});

// B-445-T04: B-445-T01 made the queue's freeze leave out a skip that still holds (its skipMark unchanged); the River's
// forecast still carried it into the queue's next batch.
test('B-445-T04: the forecast leaves out a skip that still holds, and takes it again once its mark changed', () => {
  const nodes = Array.from({ length: 12 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const id = (i: number) => nodes[i]!.id;
  const current = new Map([
    [
      1,
      [
        { step: id(0), state: 'skipped', note: 'owner check' },
        { step: id(1), state: 'open' },
      ],
    ],
  ]);
  const closed = new Map([[2, { steps: [{ step: id(2), state: 'skipped', note: 'too big' }], before: [] }]]);
  const everywhere = (heldSkips: ReadonlySet<string>) =>
    // The running batch q1-b1 is the store's own and draws its skipped step; the forecast is every batch after it.
    riverPlan(nodes, { queues: 2, rounds: 3, current, closed, heldSkips })
      .filter((b) => b.id !== 'q1-b1')
      .flatMap((b) => steps(b));
  assert.ok(everywhere(new Set()).includes('S00'), 'a skip with nothing held is carried, as before');
  assert.ok(everywhere(new Set()).includes('S02'));
  const held = everywhere(new Set([id(0), id(2)]));
  assert.ok(!held.includes('S00'), 'the skip held in the open batch is carried by none');
  assert.ok(!held.includes('S02'), 'the skip held in the closed batch is frozen by none');
  assert.ok(held.includes('S03'), 'the rest of the order still fills the batches');
  // heldSkipSteps: a latest skip whose mark is the step's mark now holds; a changed mark frees it.
  const mark = (n: WorkGraphNode) => skipMark(n, byId);
  const marks = [
    { step: id(0), mark: mark(nodes[0]!) },
    { step: id(2), mark: 'older mark' },
    { step: 'alpha:GONE', mark: 'x' },
  ];
  assert.deepEqual([...heldSkipSteps(marks, byId)], [id(0)]);
});

test('B-435-T02: a store batch is Running only while a job runs one of its steps', () => {
  assert.equal(laneStatus('running', true), 'running');
  assert.equal(laneStatus('running', false), 'waiting');
  assert.equal(laneStatus('done', false), 'done');
  assert.equal(laneStatus('waiting', true), 'waiting');
  // A tick: done, skipped, running (its job), else to do.
  const step = { id: 'a:S1', done: false, skipped: false };
  assert.equal(tickState({ ...step, done: true }, 'a:S1'), 'done');
  assert.equal(tickState({ ...step, skipped: true }, 'a:S1'), 'skipped');
  assert.equal(tickState(step, 'a:S1'), 'running');
  assert.equal(tickState(step, undefined), 'todo');
});

// Review of #1878: which served batches are closed, what the river knows of the batch before a closed one, whether a
// store batch runs and why it waits: plain functions, not the component's.
test('B-435-T02: a served batch whose sweep is not open is closed; its batch before is read from what is served', () => {
  const served = [
    {
      queue: 1,
      batch: 7,
      frozen: '2030-01-01T00:00:00Z',
      closing: { sweep: 'open', updated: null },
      carried: [],
      steps: [{ step: 'a:S1', state: 'open', pr: null }],
    },
    {
      queue: 2,
      batch: 18,
      frozen: '2030-01-01T00:00:00Z',
      closing: { sweep: 'done', updated: '2030-01-02T00:00:00Z' },
      // S5 was skipped in batch 17 and taken again; batch 17 ended over a day ago, so it is not in the past.
      carried: [{ step: 'a:S5', from: 17, reason: 'later' }],
      steps: [
        { step: 'a:S4', state: 'done', pr: 3 },
        { step: 'a:S5', state: 'skipped', pr: null },
      ],
    },
    { queue: 3, batch: 2, frozen: '2030-01-01T00:00:00Z', closing: null, carried: [], steps: [] },
  ];
  const past = [
    { queue: 3, batch: 1, ended: '2030-01-01T00:00:00Z', steps: [{ step: 'a:S9', state: 'skipped', pr: null }] },
  ];
  const lanes = servedLanes(served, past);
  assert.deepEqual(
    lanes.open.map((b) => b.queue),
    [1, 3],
  );
  assert.deepEqual(
    [...lanes.numbers],
    [
      [1, 7],
      [2, 18],
      [3, 2],
    ],
  );
  assert.deepEqual(lanes.past, [{ queue: 2, batch: 18, ended: '2030-01-02T00:00:00Z', steps: served[1]!.steps }]);
  assert.deepEqual([...lanes.closed], [[2, { steps: served[1]!.steps, before: ['a:S5'] }]]);
  // A closed batch whose batch before ended in the last day reads its skips from the past too.
  const closed3 = servedLanes([{ ...served[2]!, closing: { sweep: 'skipped', updated: null } }], past).closed.get(3);
  assert.deepEqual(closed3?.before, ['a:S9']);
});

test('B-435-T02: a store batch runs while its job, claim or agent runs, between steps too; else it says why it waits', () => {
  const steps = ['a:S1', 'a:S2'];
  const running = { repoId: 'a', stepId: 'S1', state: 'running' as const };
  assert.equal(laneRuns(steps, { active: 'a:S2', agent: null, jobs: [] }), true);
  // The agent marked S1 done and has not started S2: it has not ended, so the batch runs.
  assert.equal(laneRuns(steps, { active: undefined, agent: { ended: null }, jobs: [] }), true);
  assert.equal(laneRuns(steps, { active: undefined, agent: { ended: '2030-01-01T00:00:00Z' }, jobs: [] }), false);
  assert.equal(laneRuns(steps, { active: undefined, agent: null, jobs: [running] }), true);
  assert.equal(laneRuns(steps, { active: undefined, agent: null, jobs: [{ ...running, state: 'completed' }] }), false);
  const store = { zone: 'running' as const, status: 'running' as const };
  assert.equal(waitReason(store, true, { paused: false, prWait: false }), null);
  assert.equal(waitReason(store, false, { paused: false, prWait: false }), 'no-job');
  assert.equal(waitReason(store, false, { paused: true, prWait: false }), 'paused');
  // The PR wait is said already by its own words.
  assert.equal(waitReason(store, false, { paused: false, prWait: true }), null);
  assert.equal(waitReason({ ...store, status: 'done' }, false, { paused: false, prWait: false }), null);
  assert.equal(waitReason({ zone: 'queued', status: 'waiting' }, false, { paused: false, prWait: false }), null);
});

// B-505-T04: QueueStore.next leaves every open and skipped step of another queue's batch out of its freeze, also one of
// a queue above the count; so the River plans none of them in another queue.
test("B-505-T04, B-612: a drained queue's steps are in no other queue's next batch, and stand on its own lane", () => {
  const nodes = Array.from({ length: 6 }, (_, i) => node('S0' + (i + 1), { placement: i + 1 }));
  Object.assign(nodes[5]!, { dependsOn: ['alpha:S04'], state: 'locked' });
  const current = new Map([
    [1, [{ step: 'alpha:S01', state: 'open' }]],
    [
      2,
      [
        { step: 'alpha:S02', state: 'done' },
        { step: 'alpha:S03', state: 'open' },
        { step: 'alpha:S04', state: 'open' },
      ],
    ],
  ]);
  const plan = riverPlan(nodes, { queues: 1, current });
  assert.deepEqual(
    plan.map((b) => [b.id, steps(b)]),
    [
      ['q1-b1', ['S01']],
      ['q2-b1', ['S02', 'S03', 'S04']],
      ['q1-b2', ['S05']],
    ],
    'the step that needs S04 waits too: nothing says when a drained queue ends',
  );
  assert.ok(
    plan.find((b) => b.id === 'q2-b1')!.steps.every((x) => !x.next),
    'a drained queue starts no next step',
  );
  // With the count raised again, the queue has its own batch back.
  assert.deepEqual(steps(riverPlan(nodes, { queues: 2, current }).find((b) => b.id === 'q2-b1')!), [
    'S02',
    'S03',
    'S04',
  ]);
  // A stopped queue holds its open steps too; its skips are free (B-435-T01).
  const controls: QueueControlState[] = [{ queue: 2, control: 'stopped' }];
  const skipped = new Map([
    ...current,
    [
      2,
      [
        { step: 'alpha:S03', state: 'open' },
        { step: 'alpha:S04', state: 'skipped' },
      ],
    ],
  ] as const);
  assert.deepEqual(
    riverPlan(nodes, { queues: 2, controls, current: skipped }).map((b) => [b.id, steps(b)]),
    [
      ['q1-b1', ['S01']],
      ['q1-b2', ['S02', 'S04', 'S05']],
      ['q1-b3', ['S06']],
    ],
  );
});

test('B-505-T04, B-505-T03: the pool says which queue holds a step, and gives no day to what waits on a queue with no known end', () => {
  const now = new Date(2030, 0, 7, 9).getTime(); // nine in the morning here: five hours later is still today
  const H = 3_600_000;
  const nodes = [
    node('S01', { placement: 1, area: 'core' }),
    node('S02', { placement: 2, area: 'core' }),
    node('S03', { placement: 3, area: 'core', dependsOn: ['alpha:S01'], state: 'locked' }),
    node('S04', { placement: 4, area: 'core', dependsOn: ['alpha:S03'], state: 'locked' }),
    node('S05', { placement: 5, area: 'ops' }),
  ];
  const current = new Map([
    [1, [{ step: 'alpha:S01', state: 'open' }]],
    [2, [{ step: 'alpha:S02', state: 'open' }]],
  ]);
  // B-612: a queue above the count keeps its steps on its own lane; a stopped one has none.
  const controls: QueueControlState[] = [{ queue: 2, control: 'stopped' }];
  const plan = riverPlan(nodes, { queues: 2, controls, rounds: 1, current });
  const items = nodes.map((n, i) => ({ id: n.id, start: now + i * H, workEnd: now + (i + 1) * H }));
  const held = heldElsewhere(current, 2, controls);
  assert.deepEqual([...held], [['alpha:S02', 2]]);
  // Q-01 is Stuck, Q-02 stopped.
  const noEnd = noEndSteps(nodes, plan, new Set([1]), held);
  assert.deepEqual(
    [...noEnd],
    [
      ['alpha:S01', 1],
      ['alpha:S02', 2],
      ['alpha:S03', 1],
      ['alpha:S04', 1],
    ],
  );
  const pool = riverPool(nodes, plan, items, now, [], 'day', noEnd);
  assert.deepEqual(
    pool.groups.map((g) => [g.id, g.at === null, g.steps.map((s) => [s.id.split(':')[1], s.noEnd])]),
    [
      ['today', false, [['S05', null]]],
      [
        'later',
        true,
        [
          ['S02', 2],
          ['S03', 1],
          ['S04', 1],
        ],
      ],
    ],
  );
  assert.deepEqual(
    pool.milestones.map((m) => [m.id, m.at, m.noEnd, m.group]),
    [
      ['area alpha:ops', now + 5 * H, null, 'today'],
      ['area alpha:core', null, 1, 'later'],
    ],
  );
  // Every wait known: each has its day again.
  assert.equal(
    riverPool(nodes, plan, items, now, []).milestones.every((m) => m.at !== null),
    true,
  );
});

// B-612-T03: one reading of why a queue above the saved number is still listed, for the Timeline and the Queues section.
test("B-612-T03: a queue above the number says why in the River's words, from its latest batch and its PRs", () => {
  const words = {
    rvOver: '{why}, over the number',
    rvOverJob: 'finishes its job',
    rvOverStep: 'holds 1 step',
    rvOverSteps: 'holds {n} steps',
    rvOverPr: 'landing 1 PR',
    rvOverPrs: 'landing {n} PRs',
    rvHealthPaused: 'paused',
    rvHealthStopped: 'stopped',
  };
  type Facts = Parameters<typeof queueOverNumber>[2];
  const list = [node('S01'), node('S02', { state: 'done' }), node('S03')];
  const open = (id: string) => ({ step: `alpha:${id}`, state: 'open' });
  const batch = { queue: 2, steps: [open('S01'), open('S02'), open('S03')] };
  const facts: Facts = {
    batches: [batch],
    byId: new Map(list.map((n) => [n.id, n] as const)),
    controls: [],
    active: () => false,
    jobs: [],
  };
  const say = (count: number, over: Partial<Facts> = {}, queue = 2) =>
    queueOverNumber(queue, count, { ...facts, ...over }, words);
  const running = [{ repoId: 'alpha', stepId: 'S01', state: 'running' }];
  const paused: QueueControlState[] = [{ queue: 2, control: 'paused' }];
  const stopped: QueueControlState[] = [{ queue: 2, control: 'stopped' }];

  // S02 is done in the graph: the batch holds S01 and S03.
  assert.equal(say(1), 'holds 2 steps, over the number');
  assert.equal(say(1), overNumberText({ runs: false, steps: 2 }, words), 'the words are the River’s own');
  assert.equal(say(2), null, 'inside the number');
  assert.equal(say(1, {}, 3), null, 'no batch of its own');
  assert.equal(say(1, { batches: [{ queue: 2, steps: [open('S02')] }] }), null, 'everything in it is done');
  assert.equal(say(1, { jobs: running }), 'finishes its job, over the number');
  assert.equal(say(1, { active: (id) => id === 'alpha:S03' }), 'finishes its job, over the number', 'a claim runs it');
  assert.equal(say(1, { controls: paused, jobs: running }), 'paused, finishes its job, over the number');
  assert.equal(
    say(1, { controls: stopped, jobs: running }),
    'stopped, holds 2 steps, over the number',
    'a Stop ends the job',
  );
  // A batch its sweep closed holds nothing, but its PRs may still land; the open steps come first.
  const swept = { batches: [{ ...batch, closing: { sweep: 'done' } }] };
  assert.equal(say(1, swept), null);
  assert.equal(say(1, { ...swept, prs: 1 }), 'landing 1 PR, over the number');
  assert.equal(say(1, { ...swept, prs: 2 }), 'landing 2 PRs, over the number');
  assert.equal(say(1, { batches: [], prs: 2 }), 'landing 2 PRs, over the number', 'no batch left');
  assert.equal(say(1, { prs: 2 }), 'holds 2 steps, over the number');
  assert.equal(say(2, { ...swept, prs: 2 }), null, 'inside the number');
});
