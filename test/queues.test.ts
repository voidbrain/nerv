// F-164-T12: the one queue model (docs/decisions/workshop-v2.md, 5c). Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_SIZE,
  awaitsVerification,
  freezeBatch,
  nextInQueue,
  parkedPrerequisite,
  shippedSteps,
} from '../src/queues.ts';
import { generateQueue } from '../src/generated-queue.ts';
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

const ids = (xs: readonly string[]) => xs.map((x) => x.split(':')[1]);

test('F-185-T18: a step names its open parked prerequisite, not a done or unparked one', () => {
  const a = node('A');
  const b = node('B', { state: 'done' });
  const c = node('C');
  const s = node('S', { dependsOn: [b.id, c.id, a.id] });
  const byId = new Map([a, b, c, s].map((n) => [n.id, n]));
  assert.equal(parkedPrerequisite(s, byId, new Set([a.id, b.id])), a.id);
  assert.equal(parkedPrerequisite(s, byId, new Set([b.id])), undefined);
  assert.equal(parkedPrerequisite(s, byId, new Set()), undefined);
});

test('F-164-T12: a batch freezes the next ten ready agent steps in the committed order', () => {
  const nodes = [
    ...Array.from({ length: 12 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: 20 - i })),
    node('OWN', { placement: 0, ownerKind: 'procedure', lane: 'owner' }),
    node('LOCK', { placement: 0, state: 'locked' }),
    node('DONE', { placement: 0, state: 'done' }),
  ];
  const batch = freezeBatch(nodes, { taken: new Set() });
  assert.equal(BATCH_SIZE, 10);
  assert.deepEqual(ids(batch), ['S11', 'S10', 'S09', 'S08', 'S07', 'S06', 'S05', 'S04', 'S03', 'S02']);
  // Another queue's batch, and parked steps, are not taken again; unplaced steps come last, by id.
  const second = freezeBatch([...nodes, node('U2'), node('U1')], {
    taken: new Set(batch),
    parked: new Set(['alpha:S01']),
  });
  assert.deepEqual(ids(second), ['S00', 'U1', 'U2']);
});

// F-185-T23 (owner 2026-12-12, "ok fixes"): a batch of 5 or 6 unrelated steps ran out of context and its estimates ran
// 1.5 to 3 times over. The freeze groups steps of the first one's record or area, caps the batch by calibrated agent
// hours instead of a count alone, and a step with an owner part goes alone.
test("F-185-T23: a batch takes the first step's record and area, in order, up to the calibrated hours", () => {
  const nodes = [
    node('A1', { placement: 1, area: 'river', parent: 'F-1', agentHours: 2 }),
    node('B1', { placement: 2, area: 'chat', parent: 'F-2', agentHours: 1 }),
    node('A2', { placement: 3, area: 'river', parent: 'F-3', agentHours: 2 }),
    node('C1', { placement: 4, area: 'docs', parent: 'F-1', agentHours: 1 }),
    node('A3', { placement: 5, area: 'river', parent: 'F-4', agentHours: 2 }),
  ];
  // With a 4-hour cap: A1 (2 h), A2 (2 h); C1 shares A1's record but would pass the cap.
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), hours: 4 })), ['A1', 'A2']);
  // A larger cap: the whole river area and A1's record, never the unrelated chat step.
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), hours: 20 })), ['A1', 'A2', 'C1', 'A3']);
  // The next batch starts from the next step in order: the chat step.
  assert.deepEqual(
    ids(freezeBatch(nodes, { taken: new Set(['alpha:A1', 'alpha:A2', 'alpha:A3', 'alpha:C1']), hours: 6 })),
    ['B1'],
  );
  // A first step over the cap still runs, alone.
  const big = [
    node('BIG', { placement: 1, area: 'river', agentHours: 9 }),
    node('A9', { placement: 2, area: 'river' }),
  ];
  assert.deepEqual(ids(freezeBatch(big, { taken: new Set(), hours: 6 })), ['BIG']);
});

test("F-185-T23: a step that needs the owner's answer or a review goes alone, first when it is first", () => {
  const nodes = [
    node('GATE', { placement: 1, area: 'river', ownerKind: 'decision', agentReady: true, agentHours: 1 }),
    node('A1', { placement: 2, area: 'river', agentHours: 1 }),
    node('A2', { placement: 3, area: 'river', agentHours: 1 }),
  ];
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(), hours: 6 })), ['GATE']);
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set(['alpha:GATE']), hours: 6 })), ['A1', 'A2']);
  // Not first: it waits for a batch of its own.
  const later = [nodes[1]!, nodes[0]!, nodes[2]!].map((n, i) => ({ ...n, placement: i + 1 }));
  assert.deepEqual(ids(freezeBatch(later, { taken: new Set(), hours: 6 })), ['A1', 'A2']);
});

test('F-164-T12: the next step of a queue is the first of its batch that can start', () => {
  const nodes = [
    node('A', { placement: 1, state: 'done' }),
    node('B', { placement: 2, dependsOn: ['alpha:X'], state: 'locked' }),
    node('C', { placement: 3 }),
    node('X', { placement: 4 }),
  ];
  const batches = new Map([
    [1, ['alpha:A', 'alpha:B', 'alpha:C']],
    [2, ['alpha:X']],
  ]);
  const next = nextInQueue(1, nodes, { batches });
  // A is done; B waits on X, open in queue 2, so queue 1 takes C.
  assert.equal(next.step, 'alpha:C');
  assert.deepEqual(next.waiting, [{ step: 'alpha:B', on: 'alpha:X', queue: 2 }]);
  // A finished batch has nothing next.
  assert.deepEqual(nextInQueue(1, [node('A', { state: 'done' })], { batches: new Map([[1, ['alpha:A']]]) }), {
    step: null,
    waiting: [],
    done: true,
    skipped: [],
  });
});

test('F-239-T02: a step that the jobs of its repository hold back is passed over, with the reason', () => {
  const nodes = [node('C1', { placement: 1, repo: 'beta' }), node('G1', { placement: 2, repo: 'gamma' })];
  const batches = new Map([[2, ['beta:C1', 'gamma:G1']]]);
  const wait = { cause: 'same-record' as const, repo: 'beta', on: 'beta:C0' };
  const next = nextInQueue(2, nodes, { batches, held: (n) => (n.repo === 'beta' ? wait : null) });
  assert.equal(next.step, 'gamma:G1');
  assert.deepEqual(next.skipped, [{ step: 'beta:C1', kind: 'job', wait }]);
});

test('F-164-T12: a parked step leaves its batch and blocks what depends on it', () => {
  const nodes = [
    node('P', { placement: 1 }),
    node('Q', { placement: 2, dependsOn: ['alpha:P'], state: 'locked' }),
    node('R', { placement: 3 }),
  ];
  const batches = new Map([[1, ['alpha:P', 'alpha:Q', 'alpha:R']]]);
  const next = nextInQueue(1, nodes, { batches, parked: new Set(['alpha:P']) });
  assert.equal(next.step, 'alpha:R');
  assert.deepEqual(next.waiting, [{ step: 'alpha:Q', on: 'alpha:P', queue: 'parked' }]);
});

test('B-294: a merged (Implemented) step, or one with 0 h left, is never next; the queue skips it', () => {
  const nodes = [
    node('MERGED', { placement: 1, status: 'implemented' }),
    node('ZERO', { placement: 2, remainingHours: 0 }),
    node('WORK', { placement: 3 }),
  ];
  const batches = new Map([[1, ['alpha:MERGED', 'alpha:ZERO', 'alpha:WORK']]]);
  assert.equal(nextInQueue(1, nodes, { batches }).step, 'alpha:WORK');
  // With only steps waiting for verification left, the queue has nothing to run.
  const verifying = new Map([[1, ['alpha:MERGED', 'alpha:ZERO']]]);
  assert.equal(nextInQueue(1, nodes, { batches: verifying }).step, null);
  assert.equal(awaitsVerification(nodes[0]!), true);
  assert.equal(awaitsVerification(nodes[1]!), true);
  assert.equal(awaitsVerification(nodes[2]!), false);
});

test('F-164-T63: a generated queue takes the next ready steps in order from repositories the other queues leave free', () => {
  const nodes = [
    node('Q1', { placement: 1, remainingHours: 6 }),
    node('A2', { placement: 2, remainingHours: 2 }),
    node('B1', { repo: 'beta', placement: 3, remainingHours: 2 }),
    node('OWN', { repo: 'beta', placement: 4, ownerKind: 'procedure', lane: 'owner' }),
    node('PARK', { repo: 'beta', placement: 5 }),
    node('DONE', { repo: 'beta', placement: 6, state: 'done' }),
    node('VER', { repo: 'beta', placement: 7, status: 'implemented', remainingHours: 0 }),
    node('B2', { repo: 'beta', placement: 8, remainingHours: 3 }),
    node('B3', { repo: 'beta', placement: 9, remainingHours: 3 }),
  ];
  const g = generateQueue(nodes, { queues: [['alpha:Q1', 'alpha:A2']], parked: ['beta:PARK'], jobsPerRepo: 1 });
  assert.equal(g.queue, 2);
  assert.deepEqual(ids(g.steps), ['B1', 'B2', 'B3']);
  assert.equal(g.target, 8);
  assert.equal(g.hours, 8);
  assert.deepEqual(g.notes, [
    { step: 'beta:B1', kind: 'taken', why: 'otherRepo' },
    { step: 'beta:B2', kind: 'taken', why: 'otherRepo' },
    { step: 'beta:B3', kind: 'taken', why: 'otherRepo' },
  ]);
});

test('F-164-T63: a step in a busy repository or waiting on another queue is skipped, with the reason', () => {
  const nodes = [
    node('Q1', { placement: 1, remainingHours: 10, category: 'docs' }),
    node('G1', { repo: 'gamma', placement: 1, remainingHours: 6 }),
    node('A2', { placement: 2 }),
    node('DOC', { placement: 3, category: 'docs' }),
    node('B1', { repo: 'beta', placement: 4, state: 'locked', dependsOn: ['alpha:Q1'] }),
    node('B2', { repo: 'beta', placement: 5, remainingHours: 2 }),
    node('B3', { repo: 'beta', placement: 6, state: 'locked', dependsOn: ['beta:B2'], remainingHours: 2 }),
    node('B4', { repo: 'beta', placement: 7, state: 'locked', dependsOn: ['beta:NOPE'], remainingHours: 2 }),
    node('NOPE', { repo: 'beta', placement: 8, state: 'blocked' }),
  ];
  const g = generateQueue(nodes, { queues: [['alpha:Q1'], ['gamma:G1']], jobsPerRepo: 1 });
  assert.equal(g.queue, 3);
  assert.equal(g.target, 8);
  assert.deepEqual(ids(g.steps), ['DOC', 'B2', 'B3']);
  assert.deepEqual(g.notes, [
    { step: 'alpha:A2', kind: 'skipped', why: 'sameRepo', queue: 1, on: 'alpha:Q1' },
    { step: 'alpha:DOC', kind: 'taken', why: 'docsOnly' },
    { step: 'beta:B1', kind: 'skipped', why: 'waits', queue: 1, on: 'alpha:Q1' },
    { step: 'beta:B2', kind: 'taken', why: 'otherRepo' },
    { step: 'beta:B3', kind: 'taken', why: 'otherRepo' },
  ]);
});

test('F-239-T02: a generated queue takes steps of a repository until as many queues hold it as may run there', () => {
  const nodes = [node('Q1', { placement: 1 }), node('Q2', { placement: 2 }), node('Q3', { placement: 3 })];
  assert.deepEqual(ids(generateQueue(nodes, { queues: [['alpha:Q1'], ['alpha:Q2']] }).steps), ['Q3']);
  assert.deepEqual(generateQueue(nodes, { queues: [['alpha:Q1'], ['alpha:Q2'], ['alpha:Q3']] }).steps, []);
});

test('F-164-T63: with no queue yet, the generated one takes the next ten ready steps', () => {
  const nodes = Array.from({ length: 12 }, (_, i) => node('S' + String(i).padStart(2, '0'), { placement: i }));
  const g = generateQueue(nodes, { queues: [] });
  assert.equal(g.queue, 1);
  assert.equal(g.target, null);
  assert.equal(g.steps.length, BATCH_SIZE);
  assert.deepEqual(g.notes[0], { step: 'alpha:S00', kind: 'taken', why: 'next' });
});

// B-449-T01: on 2026-12-18 all three queues sat idle with the cause 'other': F-017-T22 waited on bricks:B-021-T01,
// B-441-T06 on B-441-T01 and F-185-T35 on F-185-T34, each prerequisite implemented but not verified and in no batch,
// and nextInQueue passed over the step without a word.
test('B-449-T01: a step waiting on a prerequisite implemented but not verified, in no batch, is listed as waiting', () => {
  const nodes = [
    node('T34', { placement: 1, status: 'implemented', remainingHours: 0 }),
    node('T35', { placement: 2, dependsOn: ['alpha:T34'] }),
  ];
  const next = nextInQueue(1, nodes, { batches: new Map([[1, ['alpha:T35']]]) });
  assert.deepEqual(next, {
    step: null,
    waiting: [{ step: 'alpha:T35', on: 'alpha:T34', queue: 'verification' }],
    done: false,
    skipped: [],
  });
});

test("B-516-T01: a step named with its own repository's prefix, or a commit type's, is named; another repository's is not", () => {
  const names = (repo: string, text: string) =>
    shippedSteps([`${repo}:F-001-T01`], [{ repo, ref: 'PR #1', text }]).size === 1;
  assert.ok(names('Harbor', 'Records: Harbor:F-001-T01 ready'));
  assert.ok(names('project-harbor', 'harbor:F-001-T01 ready'));
  assert.ok(names('alpha', 'fix:F-001-T01 invented'));
  assert.ok(names('alpha', 'Adopt beta:F-001-T01 for F-001-T01'));
  assert.ok(!names('alpha', 'Adopt beta:F-001-T01'));
});

test('B-516-T03: a title that shortens the later IDs ("F-001-T01, T02") names every step it lists, and no other', () => {
  const names = (id: string, text: string) =>
    shippedSteps([`alpha:${id}`], [{ repo: 'alpha', ref: 'PR #1', text }]).size === 1;
  assert.ok(names('F-001-T01', 'F-001-T01, T02 records'));
  assert.ok(names('F-001-T02', 'F-001-T01, T02 records'));
  assert.ok(names('F-001-T03', 'F-001-T01, T02 and T03: records'));
  assert.ok(names('F-001-T03', 'F-001-T01/T02/T03 records'));
  assert.ok(names('F-001-T03', 'F-001-T01, T02, and T03: records'));
  assert.ok(names('F-001-T02', 'F-001-T01 + T02: records'));
  assert.ok(!names('F-001-T03', 'F-001-T01, T02 records'));
  assert.ok(!names('F-001-T02', 'F-001-T01, T020 records'));
  assert.ok(!names('F-002-T02', 'F-001-T01, T02 records'));
});
