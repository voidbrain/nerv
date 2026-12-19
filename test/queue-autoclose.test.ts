// F-185-T37: NERV closes a settled batch itself (report from its data, sweep from the proposal), so the next batch
// freezes with no agent session; idempotent when an agent closed it first. Invented steps and PRs only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { autoClose, autoReport } from '../src/queue-autoclose.ts';
import { QueueStore } from '../src/queue-store.ts';
import type { StepEvidence } from '../src/queue-sweep.ts';

const at = new Date('2030-01-07T09:00:00Z');
const A = 'alpha:F-001-T01';
const B = 'alpha:F-001-T02';
const C = 'alpha:F-001-T03';
const state = (s: string): StepEvidence => ({
  task: { category: 'code', acceptance: ['A unit test'] },
  pr: { state: s, mergeCommit: s === 'MERGED' ? 'abcdef1234567' : null },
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
});

function settled(): QueueStore {
  const q = new QueueStore(new DatabaseSync(':memory:'));
  q.freeze(1, [A, B, C], at);
  q.progress(1, A, { state: 'done', pr: 12 }, at);
  q.progress(1, B, { state: 'done', pr: 13 }, at);
  q.progress(1, C, { state: 'skipped', note: 'owner question: which mock?' }, at);
  return q;
}
const evidence = new Map([
  [A, state('MERGED')],
  [B, state('OPEN')],
]);

describe('F-185-T37 NERV closes a finished batch by itself', () => {
  it('writes the report from its data: merged landed, open in review, skip naming the owner waits', () => {
    const text = autoReport(settled().current(1)!, evidence);
    assert.match(text, /Landed\n- alpha:F-001-T01 · #12 merged\n- alpha:F-001-T02 · #13 in review/);
    assert.match(text, /Waiting on the owner\n- alpha:F-001-T03 · owner question: which mock\?/);
    assert.match(text, /Failed\n- none/);
  });

  it('a skip that names no owner action is Failed', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(1, [A], at);
    q.progress(1, A, { state: 'skipped', note: 'the checks failed' }, at);
    assert.match(autoReport(q.current(1)!, new Map()), /Failed\n- alpha:F-001-T01 · the checks failed/);
  });

  it('closes the batch with no CLI call, and the next batch freezes', () => {
    const q = settled();
    assert.equal(autoClose(q, 1, evidence, at), true);
    const c = q.closing(1)!;
    assert.equal(c.sweep, 'skipped');
    assert.match(c.note!, /1 steps ready to close \(alpha:F-001-T01\)/);
    assert.match(c.report!, /Waiting on the owner/);
    assert.equal(q.freeze(1, ['alpha:F-002-T01'], at).batch, 2);
  });

  it('records nothing to close when no step qualifies', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    q.freeze(1, [A], at);
    q.progress(1, A, { state: 'skipped', note: 'waits' }, at);
    autoClose(q, 1, new Map(), at);
    assert.equal(q.closing(1)!.note, 'sweep: nothing to close');
  });

  it('does nothing while a step is open, and keeps an agent-written closing', () => {
    const open = new QueueStore(new DatabaseSync(':memory:'));
    open.freeze(1, [A], at);
    assert.equal(autoClose(open, 1, new Map(), at), false);
    const q = settled();
    q.sweep(1, 'done', 'sweep PRs alpha#3', at);
    q.report(1, 'Landed: x\nFailed: none\nWaiting on the owner: none\nNext batch: y', at);
    assert.equal(autoClose(q, 1, evidence, at), false);
    assert.equal(q.closing(1)!.note, 'sweep PRs alpha#3');
    assert.match(q.closing(1)!.report!, /^Landed: x/);
  });
});
