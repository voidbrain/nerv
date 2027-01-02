// F-239-T09: a queue's next batch is chosen beside the other queues. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freezeBatch } from '../src/queues.ts';
import { waitsBeside, type StepFacts } from '../src/queue-beside.ts';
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

const facts = (step: string, over: Partial<StepFacts> = {}): StepFacts => ({
  repo: 'alpha',
  job: '',
  step,
  areas: [],
  named: true,
  files: [],
  ...over,
});
const ids = (xs: readonly string[]) => xs.map((x) => x.split(':')[1]);

// The evening of 2026-12-30: one queue holds a step that changes README.md; the pinned order starts with two steps
// that change it too, then one that does not.
const OTHER = [facts('F-1-T01', { areas: ['docs'], files: ['README.md'] })];
const FACTS = new Map<string, StepFacts>([
  ['F-2-T01', facts('F-2-T01', { areas: ['harness'], files: ['README.md', '.harness.json'] })],
  ['F-3-T01', facts('F-3-T01', { areas: ['tools'], files: ['.harness.json', 'README.md'] })],
  ['F-4-T01', facts('F-4-T01', { areas: ['web'], files: ['web/src/app.ts'] })],
]);
const beside = (n: WorkGraphNode) => waitsBeside(FACTS.get(n.stepId)!, OTHER) !== null;

const pinned = [
  node('F-2-T01', { placement: 1, area: 'harness' }),
  node('F-3-T01', { placement: 2, area: 'tools' }),
  node('F-4-T01', { placement: 3, area: 'web' }),
];

test('F-239-T09: a step that waits beside another queue is passed over for the next one that does not', () => {
  assert.deepEqual(ids(freezeBatch(pinned, { taken: new Set(), beside })), ['F-4-T01']);
  // The pinned order decides between steps that are both free.
  assert.deepEqual(ids(freezeBatch(pinned, { taken: new Set() })), ['F-2-T01']);
});

test('F-239-T09: with nothing free the step is taken all the same', () => {
  assert.deepEqual(ids(freezeBatch(pinned.slice(0, 2), { taken: new Set(), beside })), ['F-2-T01']);
});

test('F-239-T09: what is not known is not free', () => {
  const unread = facts('F-4-T01', { files: undefined });
  assert.deepEqual(waitsBeside(unread, OTHER), { cause: 'repo-held', repo: 'alpha', unread: true });
  assert.equal(waitsBeside(facts('F-4-T01', { files: ['web/src/app.ts'] }), OTHER), null);
  assert.equal(waitsBeside(FACTS.get('F-2-T01')!, OTHER)?.cause, 'file-overlap');
});

test('F-239-T09: another repository, or one record or area of steps without named files, holds', () => {
  assert.equal(waitsBeside(facts('F-5-T01', { repo: 'beta', files: ['README.md'] }), OTHER), null);
  assert.equal(waitsBeside(facts('F-1-T02', { named: false, files: ['x.ts'] }), OTHER)?.cause, 'same-record');
  const loose = facts('F-6-T01', { named: false, areas: ['docs'], files: ['x.ts'] });
  assert.equal(waitsBeside(loose, [{ ...OTHER[0]!, named: false }])?.cause, 'same-area');
});
