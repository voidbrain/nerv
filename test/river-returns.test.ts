// F-238-T08: which work goes back down the River, from what NERV knows today: a failed train whose broken PR and fixing
// batch are both known, and a skipped step a later drawn batch took. Anything unknown says nothing. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { riverReturns, type ReturnBatch, type ReturnTrain } from '../src/river-returns.ts';

const train = (members: number[], over: Partial<ReturnTrain> = {}): ReturnTrain => ({
  repo: 'beta',
  number: 12,
  members,
  checks: 'failed',
  failed: [{ name: 'browser 3' }],
  landed: false,
  ...over,
});
const batch = (id: string, steps: Partial<ReturnBatch['steps'][number]>[]): ReturnBatch => ({
  id,
  steps: steps.map((s, i) => ({ id: `beta:F-001-T0${i + 1}`, done: false, skipped: false, pr: null, ...s })),
});
const own = (number: number, ...failed: string[]) => ({ repo: 'beta', number, failed });
const FIX = { kind: 'fix', repo: 'beta', pr: 17, train: 12, to: 'q2-b1', reason: null };
const fixing = [batch('q1-b1', [{}]), batch('q2-b1', [{ pr: 17 }])];

describe('F-238-T08 the River’s return lines', () => {
  it('a failed train of one PR points at the batch with an open step on that PR', () => {
    assert.deepEqual(riverReturns([train([17])], [], fixing, []), [FIX]);
  });
  it('of several PRs, the one that fails the same check on its own broke it', () => {
    assert.deepEqual(riverReturns([train([6, 17])], [own(6), own(17, 'browser 3')], fixing, []), [FIX]);
  });
  it('a running job on the PR is a fix too, in the batch that holds its step', () => {
    const batches = [batch('q2-b1', [{ id: 'beta:F-001-T09' }])];
    const job = { repoId: 'beta', state: 'running', stepId: 'beta:F-001-T09', pr: 17 };
    assert.deepEqual(riverReturns([train([17])], [], batches, [job]), [FIX]);
    assert.deepEqual(riverReturns([train([17])], [], batches, [{ ...job, state: 'completed' }]), []);
  });
  it('says nothing when the broken PR is not known: none, two, or another check of its own', () => {
    const trains = [train([6, 17])];
    assert.deepEqual(riverReturns(trains, [], fixing, []), []);
    assert.deepEqual(riverReturns(trains, [own(6, 'browser 3'), own(17, 'browser 3')], fixing, []), []);
    assert.deepEqual(riverReturns(trains, [own(17, 'unit')], fixing, []), []);
  });
  it('the broken PR not known: from the train, naming no PR, to the one batch that has all it can be', () => {
    const trains = [train([6, 17])];
    const unnamed = { ...FIX, pr: null };
    const both = [batch('q1-b1', [{}]), batch('q2-b1', [{ pr: 6 }, { pr: 17 }])];
    // none fails the check on its own, or more than one does
    assert.deepEqual(riverReturns(trains, [], both, []), [unnamed]);
    assert.deepEqual(riverReturns(trains, [own(6, 'browser 3'), own(17, 'browser 3')], both, []), [unnamed]);
    // two of three fail it: the third is not one of them, whoever has it
    const three = [own(6, 'browser 3'), own(17, 'browser 3'), own(11)];
    assert.deepEqual(riverReturns([train([6, 11, 17])], three, both, []), [unnamed]);
    assert.deepEqual(riverReturns([train([6, 11, 17])], [], both, []), []);
    // with two batches it can be either
    assert.deepEqual(riverReturns(trains, [], [batch('q1-b1', [{ pr: 6 }]), batch('q2-b1', [{ pr: 17 }])], []), []);
  });
  it('the broken PR not known, a job on the train itself: it has the fix', () => {
    const batches = [batch('q1-b1', [{ pr: 6 }]), batch('q2-b1', [{ id: 'beta:F-001-T09' }])];
    const job = { repoId: 'beta', state: 'running', stepId: 'beta:F-001-T09', pr: 12 };
    assert.deepEqual(riverReturns([train([6, 17])], [], batches, [job]), [{ ...FIX, pr: null }]);
    const agent = { ...job, stepId: 'F-009-T09' };
    const outside = { ...FIX, pr: null, to: null, outside: true };
    assert.deepEqual(riverReturns([train([6, 17])], [], batches, [agent], []), [outside]);
    // nobody known on it: nothing is said
    assert.deepEqual(riverReturns([train([6, 17])], [], [], [], []), []);
  });
  it('says nothing when no batch is known to fix it: the step that opened the PR, done or skipped, is not a fix', () => {
    for (const over of [{ done: true }, { skipped: true }, { id: 'alpha:F-001-T01' }])
      assert.deepEqual(riverReturns([train([17])], [], [batch('q2-b1', [{ pr: 17, ...over }])], []), []);
  });
  it('worked on where no drawn batch has it: outside the queues; not said while the queues or jobs are unread', () => {
    const step = (busy: boolean) => [{ id: 'beta:F-003-T01', prs: [17], busy }];
    const outside = { ...FIX, to: null, outside: true };
    const sent = [{ ...own(17), sentBack: { reason: 'The menu closes too soon.' } }];
    const back = { kind: 'sent-back', repo: 'beta', pr: 17, to: null, outside: true, reason: sent[0]!.sentBack.reason };
    // a live claim on the PR's step
    assert.deepEqual(riverReturns([train([17])], [], [], [], step(true)), [outside]);
    assert.deepEqual(riverReturns([], sent, [], [], step(true)), [back]);
    // an outside agent that names the PR, whose steps are not known
    const agent = { repoId: 'beta', state: 'running', stepId: 'F-009-T09', pr: 17 };
    assert.deepEqual(riverReturns([], sent, [], [agent], []), [back]);
    assert.deepEqual(riverReturns([], sent, [], [agent]), []);
    // nobody: said of a PR sent back, not of a failed train
    assert.deepEqual(riverReturns([train([17])], [], [], [], step(false)), []);
    // a batch that has it comes first
    assert.deepEqual(riverReturns([train([17])], [], fixing, [agent], step(true)), [FIX]);
  });
  it('a landed, running or not yet opened train goes nowhere', () => {
    for (const over of [{ landed: true }, { checks: 'running' as const }, { number: null }])
      assert.deepEqual(riverReturns([train([17], over)], [], fixing, []), []);
  });
  it('a skipped step points from its batch at the first later one that has it open', () => {
    const took = { id: 'beta:F-002-T05' };
    const batches = [
      batch('q1-b1', [{ ...took, skipped: true }]),
      batch('q1-b2', [took]),
      batch('q1-b3', [{ ...took, id: 'beta:F-009-T09' }]),
    ];
    assert.deepEqual(riverReturns([], [], batches, []), [
      { kind: 'carry', step: 'beta:F-002-T05', from: 'q1-b1', to: 'q1-b2', reason: null },
    ]);
    assert.deepEqual(riverReturns([], [], [batches[0]!], []), []);
  });
});
