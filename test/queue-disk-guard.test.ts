// B-440-T01: the disk filled during the day because no worktree sweep ran after the night's batches and nothing stopped
// the queues. The supervisor sweeps every coding repo after a batch ends and once a night, and starts nothing (one inbox
// notice) while free space is under 20 GB. Fake clock, fake disk, fake sweep on a real queue store. Invented steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { WorkGraphNode } from '../src/live-index.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';

const A1 = 'alpha:F-001-T01';
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: 'alpha',
    stepId: id.split(':')[1]!,
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;

function harness(freeGB: number | null) {
  const db = new DatabaseSync(':memory:');
  const queues = new QueueStore(db);
  let clock = new Date('2030-01-08T09:00:00.000Z');
  const state: { freeGB: number | null; afterSweep?: number } = { freeGB };
  const cards: string[] = [];
  const notes: string[] = [];
  let sweeps = 0;
  const deps: QueueSupervisorDeps = {
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [node(A1)],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async (a) => {
      cards.push(a.tool);
      return { approvalId: `ap-${cards.length}`, outcome: 'approval', reason: 'Blue' };
    },
    startStep: async () => ({ state: 'failed', reason: 'not used' }),
    notify: (m) => notes.push(m),
    diskFreeGB: () => state.freeGB,
    sweepWorktrees: async () => {
      sweeps++;
      if (state.afterSweep !== undefined) state.freeGB = state.afterSweep;
    },
    now: () => clock,
  };
  return {
    queues,
    state,
    cards,
    notes,
    sweeps: () => sweeps,
    supervisor: new QueueSupervisor(deps),
    advance: (ms: number) => (clock = new Date(clock.getTime() + ms)),
  };
}

describe('B-440-T01 QueueSupervisor: disk guard and worktree sweep', () => {
  it('under 20 GB free it starts nothing, says why in the queue status, and sends one inbox notice', async () => {
    const h = harness(12);
    h.queues.freeze(1, [A1]);
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.cards.length, 0);
    assert.equal(h.notes.length, 1);
    assert.match(h.notes[0]!, /12\.0 GB free/);
    const st = h.supervisor.status()[0]!;
    assert.match(st.wait!, /free space/);
    assert.ok(st.causes.includes('disk'));
  });

  it('with 20 GB free or more it proposes the batch as before, and says nothing', async () => {
    const h = harness(20);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
    assert.equal(h.notes.length, 0);
  });

  it('resumes when the space is back, and a second drop says its notice again', async () => {
    const h = harness(12);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    h.state.freeGB = 60;
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
    h.state.freeGB = 5;
    await h.supervisor.tick();
    assert.equal(h.notes.length, 2);
  });

  it('a disk it cannot read does not pause the queues', async () => {
    const h = harness(null);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    assert.equal(h.cards.length, 1);
    assert.equal(h.notes.length, 0);
  });

  it('runs the sweep when the space is low, and starts again if that freed enough', async () => {
    const h = harness(12);
    h.queues.freeze(1, [A1]);
    h.state.afterSweep = 80;
    await h.supervisor.tick();
    assert.ok(h.sweeps() >= 1);
    assert.equal(h.cards.length, 1);
    assert.equal(h.notes.length, 0);
  });

  it('sweeps once when a batch ends, not again on the next pass', async () => {
    const h = harness(100);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const before = h.sweeps();
    h.queues.progress(1, A1, { state: 'done', pr: 7 });
    await h.supervisor.tick();
    assert.equal(h.sweeps(), before + 1);
    await h.supervisor.tick();
    assert.equal(h.sweeps(), before + 1);
  });

  it('sweeps once a night: again after 24 hours, not before', async () => {
    const h = harness(100);
    h.queues.freeze(1, [A1]);
    await h.supervisor.tick();
    const first = h.sweeps();
    assert.equal(first, 1);
    h.advance(23 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.sweeps(), first);
    h.advance(2 * 3_600_000);
    await h.supervisor.tick();
    assert.equal(h.sweeps(), first + 1);
  });
});
