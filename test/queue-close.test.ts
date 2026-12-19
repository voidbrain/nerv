// F-185-T37: NERV closes a finished batch itself: the report from its own data and the sweep from its proposal, so the
// next batch freezes with no CLI call. Across the join: queue store → supervisor → closing → freeze gate. Invented data.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import type { StepEvidence } from '../src/queue-sweep.ts';

const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';
const NOW = new Date('2030-01-08T10:00:00Z');

const merged: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'MERGED', mergeCommit: 'abcdef1234567' },
  runs: [
    {
      databaseId: 1,
      workflowName: 'CI',
      status: 'completed',
      conclusion: 'success',
      attempt: 1,
      event: 'push',
      headBranch: 'main',
    },
  ],
};
const open: StepEvidence = {
  task: { acceptance: ['It works.'] },
  pr: { state: 'OPEN', mergeCommit: null },
  runs: null,
};

function world(evidence: Map<string, StepEvidence>) {
  const db = new DatabaseSync(':memory:');
  const q = new QueueStore(db);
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
    closeEvidence: () => evidence,
    now: () => NOW,
  });
  const settle = async () => {
    await supervisor.tick();
    await new Promise((r) => setTimeout(r, 10));
  };
  return { q, supervisor, settle };
}

describe('F-185-T37 NERV closes a finished batch', () => {
  it('writes the report and the sweep, and the next batch freezes with no CLI call', async () => {
    const w = world(
      new Map([
        [A, merged],
        [B, open],
      ]),
    );
    w.q.freeze(1, [A, B, C], NOW);
    w.q.progress(1, A, { state: 'done', pr: 7 }, NOW);
    w.q.progress(1, B, { state: 'done', pr: 8 }, NOW);
    w.q.progress(1, C, { state: 'skipped', note: 'needs an owner decision on the wording' }, NOW);
    assert.throws(() => w.q.freeze(1, [A], NOW), /not closed/, 'the gate holds before the closing');
    await w.settle();
    const closing = w.q.closing(1)!;
    assert.equal(closing.sweep, 'skipped');
    assert.match(closing.note!, /F-001-T01/, 'the merged, green step is named for closing');
    assert.match(closing.report!, /Landed\n- alpha:F-001-T01 · #7 merged\n- alpha:F-001-T02 · #8 in review/);
    assert.match(closing.report!, /Waiting on the owner\n- alpha:F-001-T03 skipped: needs an owner decision/);
    assert.match(closing.report!, /Failed\n- none/);
    assert.equal(w.q.freeze(1, [A], NOW).batch, 2, 'the next batch freezes');
  });

  it('records "sweep: nothing to close" when no step is ready to close', async () => {
    const w = world(new Map([[A, open]]));
    w.q.freeze(1, [A], NOW);
    w.q.progress(1, A, { state: 'done', pr: 7 }, NOW);
    await w.settle();
    assert.equal(w.q.closing(1)!.note, 'sweep: nothing to close');
  });

  it('leaves a report an agent wrote first, and is idempotent', async () => {
    const w = world(new Map([[A, merged]]));
    w.q.freeze(1, [A], NOW);
    w.q.progress(1, A, { state: 'done', pr: 7 }, NOW);
    const own = 'Landed\nx\nFailed\nx\nWaiting on the owner\nx\nNext batch\nx';
    w.q.report(1, own, NOW);
    await w.settle();
    assert.equal(w.q.closing(1)!.report, own);
    assert.equal(w.q.closing(1)!.sweep, 'skipped');
    const written = w.q.closing(1)!.updated;
    await w.settle();
    assert.equal(w.q.closing(1)!.updated, written);
  });

  it('closes nothing while a step is open', async () => {
    const w = world(new Map());
    w.q.freeze(1, [A, B], NOW);
    w.q.progress(1, A, { state: 'done', pr: 7 }, NOW);
    await w.settle();
    assert.equal(w.q.closing(1)?.report ?? null, null);
  });
});
