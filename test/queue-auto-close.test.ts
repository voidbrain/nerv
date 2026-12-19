// F-185-T37: every batch end waited for an agent session to write the report and the sweep before the freeze gate let the
// next batch start. NERV now closes a finished batch from its own data, then freezes the next. Across the join: queue
// store → supervisor → closing → freeze gate. Invented repos and steps.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { QueueNext } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import type { StepEvidence } from '../src/queue-sweep.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';
const NEXT = 'alpha:F-002-T01';

const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: [
    {
      databaseId: 9,
      workflowName: 'CI',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      event: 'push',
      headBranch: 'main',
    },
  ],
};
const inReview: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'OPEN', mergeCommit: null },
  runs: null,
};

function world(evidence: Map<string, StepEvidence>) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
  const clock = new Date('2030-01-08T10:00:00Z');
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
    sweepEvidence: () => evidence,
    next: async (queue): Promise<QueueNext> => {
      const batch = q.freeze(queue, [NEXT], clock);
      return { frozen: true, batch, note: 'frozen' };
    },
    now: () => clock,
  });
  return { q, supervisor, clock };
}

describe('F-185-T37 NERV closes a finished batch by itself', () => {
  it('writes the report and the sweep from queue data, then the next batch freezes with no CLI call', async () => {
    const w = world(
      new Map([
        [A, merged],
        [B, inReview],
      ]),
    );
    w.q.freeze(1, [A, B, C], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    w.q.progress(1, B, { state: 'done', pr: 8 }, w.clock);
    w.q.progress(1, C, { state: 'skipped', note: 'owner question: which runner?' }, w.clock);
    await w.supervisor.tick();
    const first = w.q.closing(1, 1)!;
    assert.notEqual(first.sweep, 'open');
    assert.match(first.report!, /## Landed[\s\S]*alpha:F-001-T01 · #7 · merged/);
    assert.match(first.report!, /alpha:F-001-T02 · #8 · in review/);
    assert.match(first.report!, /## Waiting on the owner\n- alpha:F-001-T03 · skipped: owner question/);
    assert.match(first.sweep === 'skipped' ? first.note! : '', /close alpha:F-001-T01/);
    assert.equal(w.q.current(1)!.batch, 2, 'the next batch is frozen');
    assert.deepEqual(
      w.q.current(1)!.steps.map((s) => s.step),
      [NEXT],
    );
  });

  it('records "nothing to close" when no step closes', async () => {
    const w = world(new Map());
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'skipped', note: 'needs the live service' }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.q.closing(1, 1)!.note, 'sweep: nothing to close');
    assert.equal(w.q.current(1)!.batch, 2);
  });

  it('keeps a closing an agent wrote first, and is idempotent', async () => {
    const w = world(new Map([[A, merged]]));
    w.q.freeze(1, [A], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    const text = '## Landed\nby the agent\n## Failed\n## Waiting on the owner\n## Next batch';
    w.q.report(1, text, w.clock);
    w.q.sweep(1, 'done', 'PR #9', w.clock);
    await w.supervisor.tick();
    const closing = w.q.closing(1, 1)!;
    assert.equal(closing.report, text);
    assert.equal(closing.note, 'PR #9');
    assert.equal(w.q.current(1)!.batch, 2);
    await w.supervisor.tick();
    assert.equal(w.q.current(1)!.batch, 2, 'a second pass changes nothing');
  });

  it('closes nothing while a step is open or the queue is paused (the freeze waits)', async () => {
    const w = world(new Map());
    w.q.freeze(1, [A, B], new Date('2030-01-08T09:00:00Z'));
    w.q.progress(1, A, { state: 'done', pr: 7 }, w.clock);
    await w.supervisor.tick();
    assert.equal(w.q.closing(1, 1)!.report, null);
    w.q.progress(1, B, { state: 'skipped', note: 'later' }, w.clock);
    w.q.setControl(1, 'paused', w.clock);
    await w.supervisor.tick();
    assert.notEqual(w.q.closing(1, 1)!.report, null, 'the closing is written');
    assert.equal(w.q.current(1)!.batch, 1, 'a paused queue freezes no next batch');
  });
});
