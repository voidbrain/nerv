// B-663: NERV froze a batch only when the one before it closed, so a queue the owner had just added never started: it
// stood as idle with "no batch frozen" and no reason. Across the join: queue store, supervisor, freeze. Invented steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore, type QueueNext } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const STEP = 'alpha:F-001-T01';

function world(saved: boolean, ready = true) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  let now = new Date('2030-01-08T10:00:00Z');
  let asked = 0;
  if (saved) q.grants.setStanding({ queue: 1, ...DEFAULT_QUEUE_RUNNER, steps: 1, base: 'BASE-01' }, 'ap-1', now);
  const supervisor = new QueueSupervisor({
    db,
    settings: () => ({ queues: 1 }),
    nodes: async () => [],
    repos: () => ['alpha'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => 'en',
    note: () => undefined,
    approval: () => null,
    act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
    startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
    timeZone: () => 'UTC',
    next: async (queue): Promise<QueueNext> => {
      asked++;
      if (!ready) return { frozen: false, batch: null, note: `${STEP} skipped: a lane holds it` };
      return { frozen: true, batch: q.freeze(queue, [STEP], now), note: 'batch 1 frozen: 1 steps.' };
    },
    now: () => now,
  });
  return {
    q,
    supervisor,
    asked: () => asked,
    later: (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000)),
  };
}

describe('B-663 a new queue makes its first batch by itself', () => {
  it('freezes the first batch in the pass after the owner saved it, once', async () => {
    const w = world(true);
    await w.supervisor.tick();
    assert.deepEqual(
      w.q.current(1)?.steps.map((s) => s.step),
      [STEP],
    );
    await w.supervisor.tick();
    assert.equal(w.asked(), 1);
    assert.equal(w.q.current(1)?.batch, 1);
  });

  it('says why it has none, and asks again after the same wait as any batch', async () => {
    const w = world(true, false);
    await w.supervisor.tick();
    const wait = () => w.supervisor.status().find((s) => s.queue === 1)?.wait ?? '';
    assert.match(wait(), /alpha:F-001-T01 skipped: a lane holds it/);
    w.later(1);
    await w.supervisor.tick();
    assert.equal(w.asked(), 1);
    assert.match(wait(), /a lane holds it/, 'the reason stays while it waits');
    w.later(6);
    await w.supervisor.tick();
    assert.equal(w.asked(), 2);
  });

  it('freezes nothing for a queue nobody saved, or one that is paused', async () => {
    const unsaved = world(false);
    await unsaved.supervisor.tick();
    assert.equal(unsaved.asked(), 0);
    const paused = world(true);
    paused.q.setControl(1, 'paused', new Date('2030-01-08T10:00:00Z'));
    await paused.supervisor.tick();
    assert.equal(paused.asked(), 0);
  });
});
