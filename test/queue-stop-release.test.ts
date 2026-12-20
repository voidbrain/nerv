// F-251-T01: a Stop frees the batch steps no job started, so another queue's freeze can take them. The stopped job's step
// stays with the queue (Resume continues it), done and skipped steps stay as they are, Pause keeps everything. Across the
// join: supervisor.control → QueueStore batch rows → another queue's freeze. Invented steps only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const RUN = 'a:F-001-T01'; // its job runs
const FREE1 = 'a:F-001-T02';
const FREE2 = 'a:F-001-T03';
const DONE = 'a:F-001-T04';
const SKIP = 'a:F-001-T05';
const AT = new Date('2030-01-08T09:00:00.000Z');

function node(id: string, placement: number): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:F-001`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement,
    ownerKind: null,
    remainingHours: 0.5,
    agentHours: 0.5,
    ownerHours: null,
    estimate: 0.5,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

function world() {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  const nodes = [RUN, FREE1, FREE2, DONE, SKIP].map((id, i) => node(id, i + 1));
  q.freeze(1, [RUN, FREE1, FREE2, DONE, SKIP], AT);
  q.progress(1, DONE, { state: 'done', pr: 5 }, AT);
  q.progress(1, SKIP, { state: 'skipped', note: 'invented: waits' }, AT);
  q.grants.claimJob({ queue: 1, batch: 1, step: RUN, runner: 'claude', model: 'default', round: 1 });
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 2 }),
    nodes: async () => nodes,
    repos: () => ['a'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    now: () => AT,
  });
  return { q, nodes, supervisor };
}

const states = (q: QueueStore) => Object.fromEntries(q.current(1)!.steps.map((s) => [s.step, s.state]));

describe('F-251-T01 Stop releases the batch steps no job started', () => {
  it('frees the unstarted steps for another queue, keeps the running one, the done and the skipped', async () => {
    const { q, nodes, supervisor } = world();
    assert.equal(q.next(2, nodes, AT).frozen, false, 'before a Stop queue 1 holds its open steps');

    await supervisor.control(1, 'stop');

    assert.deepEqual(states(q), {
      [RUN]: 'open',
      [FREE1]: 'skipped',
      [FREE2]: 'skipped',
      [DONE]: 'done',
      [SKIP]: 'skipped',
    });
    const next = q.next(2, nodes, AT);
    assert.equal(next.frozen, true);
    const taken = next.batch!.steps.map((s) => s.step);
    assert.ok(taken.includes(FREE1) && taken.includes(FREE2), 'queue 2 takes the released steps');
    assert.ok(!taken.includes(RUN) && !taken.includes(DONE), 'never the kept step nor the done one');
  });

  it('Resume never runs a released step; the batch closes once the kept step ends', async () => {
    const { q, supervisor } = world();
    await supervisor.control(1, 'stop');
    await supervisor.control(1, 'resume');
    assert.deepEqual(
      q
        .current(1)!
        .steps.filter((s) => s.state === 'open')
        .map((s) => s.step),
      [RUN],
    );
    q.progress(1, RUN, { state: 'done', pr: 6 }, AT);
    assert.equal(
      q.current(1)!.steps.some((s) => s.state === 'open'),
      false,
    );
  });

  it('a Resumed queue does not hold its released steps as skipped ones', async () => {
    const { q, nodes, supervisor } = world();
    await supervisor.control(1, 'stop');
    await supervisor.control(1, 'resume');
    assert.deepEqual(
      q.next(2, nodes, AT).batch!.steps.map((s) => s.step),
      [FREE1, FREE2],
    );
  });

  it('a Pause releases nothing', async () => {
    const { q, supervisor } = world();
    await supervisor.control(1, 'pause');
    assert.equal(states(q)[FREE1], 'open');
    assert.equal(states(q)[FREE2], 'open');
  });
});
