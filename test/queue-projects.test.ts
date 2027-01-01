// F-185-T78: a queue takes whole projects. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQueueRuns } from '../src/queue-runs.ts';
import { idleProjects, leftOutInProjects, outsideProjects } from '../src/queue-projects.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DatabaseSync } from 'node:sqlite';
import { QueueStore } from '../src/queue-store.ts';

const node = (repo: string, id: string, over: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id: `${repo}:${id}`,
    repo,
    stepId: id,
    kind: 'step',
    state: 'available',
    ownerKind: null,
    agentReady: null,
    category: null,
    dependsOn: [],
    ...over,
  }) as WorkGraphNode;

test('F-185-T78: a run names whole projects, and an old run with named steps parses as before', () => {
  const [run] = parseQueueRuns([{ runner: 'claude', model: 'default', start: 'now', projects: ['alpha', 'beta'] }]);
  assert.deepEqual(run!.projects, ['alpha', 'beta']);
  const [old] = parseQueueRuns([{ runner: 'claude', model: 'default', start: 'now', steps: ['B-001-T01'] }]);
  assert.equal(old!.projects, undefined);
  assert.throws(() => parseQueueRuns([{ runner: 'claude', model: 'default', start: 'now', projects: [] }]));
  assert.throws(() => parseQueueRuns([{ runner: 'claude', model: 'default', start: 'now', projects: ['A b'] }]));
  assert.throws(() =>
    parseQueueRuns([{ runner: 'claude', model: 'default', start: 'now', projects: ['alpha'], verify: true }]),
  );
});

test('F-185-T78: the steps of other projects are outside the queue', () => {
  const nodes = [node('alpha', 'B-001-T01'), node('beta', 'B-001-T01'), node('gamma', 'B-002-T01')];
  assert.deepEqual(outsideProjects(nodes, ['alpha', 'gamma']), ['beta:B-001-T01']);
  assert.deepEqual(outsideProjects(nodes, undefined), []);
});

test('F-185-T78: a project nobody works on has no queue step, no running job and no claim', () => {
  const repos = ['alpha', 'beta', 'gamma', 'delta'];
  assert.deepEqual(
    idleProjects(repos, { queued: ['alpha:B-001-T01'], running: ['beta:B-002-T01'], claimed: ['gamma:B-003-T01'] }),
    ['delta'],
  );
  assert.deepEqual(idleProjects(repos, { queued: [], running: [], claimed: [] }), repos);
});

test('F-185-T78: the freeze of a queue on whole projects takes their steps only, and says what it left out', () => {
  const step = (repo: string, id: string, placement: number, over: Partial<WorkGraphNode> = {}) =>
    node(repo, id, { placement, area: 'misc', parent: null, agentHours: 1, prs: [], tier: null, ...over });
  const nodes = [
    step('beta', 'B-001-T01', 1),
    step('alpha', 'B-001-T01', 2),
    step('alpha', 'B-001-T02', 3, { ownerKind: 'answer', agentReady: false }),
  ];
  const q = new QueueStore(new DatabaseSync(':memory:'));
  const r = q.next(
    1,
    nodes,
    new Date('2030-01-07T09:00:00Z'),
    new Map(),
    [],
    new Map(),
    new Map(),
    new Map(),
    false,
    null,
    [],
    ['alpha'],
  );
  assert.deepEqual(
    r.batch?.steps.map((s) => s.step),
    ['alpha:B-001-T01'],
  );
  assert.match(r.note, /left out of alpha: 0 too big for a job, 1 of the owner, 0 waiting/);
});

test('F-185-T78: what the queue does not take is counted: the owner’s, the waiting, and what is too big', () => {
  const nodes = [
    node('alpha', 'B-001-T01'),
    node('alpha', 'B-001-T02', { ownerKind: 'answer', agentReady: false }),
    node('alpha', 'B-001-T03', { agentReady: false }),
    node('alpha', 'B-001-T04'),
    node('beta', 'B-001-T01', { ownerKind: 'answer', agentReady: false }),
  ];
  assert.deepEqual(leftOutInProjects(nodes, ['alpha'], new Set(['alpha:B-001-T04'])), {
    owner: 1,
    waiting: 1,
    big: 1,
  });
});
