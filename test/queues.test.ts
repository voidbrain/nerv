// F-164-T12: the one queue model (docs/decisions/workshop-v2.md, 5c). Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_SIZE, awaitsVerification, freezeBatch, nextInQueue } from '../src/queues.ts';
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

test('B-323: a batch leaves out steps already implemented or with no hours left, as the queue does (B-294)', () => {
  // As the coordinator reported them on 2026-12-11: implemented, nothing remaining, and still agent-ready.
  const nodes = [
    node('IMPL', { placement: 0, status: 'implemented', remainingHours: 0, agentReady: true }),
    node('ZERO', { placement: 1, remainingHours: 0, agentReady: true }),
    node('OPEN', { placement: 2, agentReady: true }),
  ];
  assert.deepEqual(ids(freezeBatch(nodes, { taken: new Set() })), ['OPEN']);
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
  const next = nextInQueue(1, nodes, { batches, running: new Map() });
  // A is done; B waits on X, open in queue 2, so queue 1 takes C.
  assert.equal(next.step, 'alpha:C');
  assert.deepEqual(next.waiting, [{ step: 'alpha:B', on: 'alpha:X', queue: 2 }]);
  // A finished batch has nothing next.
  assert.deepEqual(
    nextInQueue(1, [node('A', { state: 'done' })], { batches: new Map([[1, ['alpha:A']]]), running: new Map() }),
    {
      step: null,
      waiting: [],
      done: true,
    },
  );
});

test('F-164-T12: never two jobs in one repository, except docs-only steps', () => {
  const nodes = [
    node('C1', { placement: 1, repo: 'beta', category: 'code' }),
    node('D1', { placement: 2, repo: 'beta', category: 'docs' }),
    node('G1', { placement: 3, repo: 'gamma' }),
  ];
  const batches = new Map([[2, ['beta:C1', 'beta:D1', 'gamma:G1']]]);
  // beta runs a code step in queue 1: queue 2 skips beta's code step, and a docs step may share only with docs.
  const busyCode = new Map([['beta', { queue: 1, step: 'beta:Z', docsOnly: false }]]);
  assert.equal(nextInQueue(2, nodes, { batches, running: busyCode }).step, 'gamma:G1');
  const busyDocs = new Map([['beta', { queue: 1, step: 'beta:Z', docsOnly: true }]]);
  assert.equal(nextInQueue(2, nodes, { batches, running: busyDocs }).step, 'beta:D1');
});

test('F-164-T12: a parked step leaves its batch and blocks what depends on it', () => {
  const nodes = [
    node('P', { placement: 1 }),
    node('Q', { placement: 2, dependsOn: ['alpha:P'], state: 'locked' }),
    node('R', { placement: 3 }),
  ];
  const batches = new Map([[1, ['alpha:P', 'alpha:Q', 'alpha:R']]]);
  const next = nextInQueue(1, nodes, { batches, running: new Map(), parked: new Set(['alpha:P']) });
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
  assert.equal(nextInQueue(1, nodes, { batches, running: new Map() }).step, 'alpha:WORK');
  // With only steps waiting for verification left, the queue has nothing to run.
  const verifying = new Map([[1, ['alpha:MERGED', 'alpha:ZERO']]]);
  assert.equal(nextInQueue(1, nodes, { batches: verifying, running: new Map() }).step, null);
  assert.equal(awaitsVerification(nodes[0]!), true);
  assert.equal(awaitsVerification(nodes[1]!), true);
  assert.equal(awaitsVerification(nodes[2]!), false);
});
