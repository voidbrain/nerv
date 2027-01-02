import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  baselineOf,
  oneJobShare,
  refusedCallsPerJob,
  repairsAfterClose,
  startToMergeMinutes,
  type QualityJob,
  type QualityStep,
} from '../src/job-quality.ts';

const step = (id: string, over: Partial<QualityStep> = {}): QualityStep => ({
  id,
  startedAt: '2026-12-01T08:00:00Z',
  mergedAt: null,
  closedAt: null,
  jobs: 1,
  repairs: [],
  ...over,
});

test('oneJobShare: share of closed steps that finished with one job', () => {
  const steps = [
    step('A', { closedAt: '2026-12-02T00:00:00Z', jobs: 1 }),
    step('B', { closedAt: '2026-12-02T00:00:00Z', jobs: 3 }),
    step('C', { closedAt: '2026-12-02T00:00:00Z', jobs: 1 }),
    step('D', { closedAt: '2026-12-02T00:00:00Z', jobs: 2 }),
    step('E', { jobs: 1 }),
  ];
  assert.equal(oneJobShare(steps), 0.5);
});

test('oneJobShare: none without a closed step', () => {
  assert.equal(oneJobShare([]), null);
  assert.equal(oneJobShare([step('E')]), null);
});

test('refusedCallsPerJob: mean over jobs that have a count', () => {
  const jobs: QualityJob[] = [
    { step: 'A', refusedCalls: 4 },
    { step: 'B', refusedCalls: 0 },
    { step: 'C', refusedCalls: null },
    { step: 'D', refusedCalls: 2 },
  ];
  assert.equal(refusedCallsPerJob(jobs), 2);
});

test('refusedCallsPerJob: none when no job has a count', () => {
  assert.equal(refusedCallsPerJob([]), null);
  assert.equal(refusedCallsPerJob([{ step: 'A', refusedCalls: null }]), null);
});

test('startToMergeMinutes: median over merged steps', () => {
  const steps = [
    step('A', { mergedAt: '2026-12-01T08:10:00Z' }),
    step('B', { mergedAt: '2026-12-01T09:00:00Z' }),
    step('C', { mergedAt: '2026-12-01T08:30:00Z' }),
    step('D'),
  ];
  assert.equal(startToMergeMinutes(steps), 30);
});

test('startToMergeMinutes: none without a merged step; a merge before its start is ignored', () => {
  assert.equal(startToMergeMinutes([step('D')]), null);
  assert.equal(startToMergeMinutes([step('X', { mergedAt: '2026-11-30T08:00:00Z' })]), null);
});

test('repairsAfterClose: mean repairs within 14 days, only of steps whose window has passed', () => {
  const closedAt = '2026-12-01T00:00:00Z';
  const steps = [
    step('A', {
      closedAt,
      repairs: [{ at: '2026-12-03T00:00:00Z' }, { at: '2026-12-14T00:00:00Z' }, { at: '2026-12-20T00:00:00Z' }],
    }),
    step('B', { closedAt }),
    step('C', { closedAt: '2026-12-25T00:00:00Z', repairs: [{ at: '2026-12-26T00:00:00Z' }] }),
    step('D', { repairs: [{ at: '2026-12-03T00:00:00Z' }] }),
  ];
  assert.equal(repairsAfterClose(steps, '2026-12-28T00:00:00Z'), 1);
});

test('repairsAfterClose: none when no step has a complete window', () => {
  const young = step('C', { closedAt: '2026-12-25T00:00:00Z' });
  assert.equal(repairsAfterClose([young], '2026-12-28T00:00:00Z'), null);
  assert.equal(repairsAfterClose([], '2026-12-28T00:00:00Z'), null);
});

test('baselineOf: none until a month of samples exists, then the median', () => {
  const samples = [
    { at: '2026-12-10T00:00:00Z', value: 3 },
    { at: '2026-12-20T00:00:00Z', value: 1 },
    { at: '2026-12-28T00:00:00Z', value: 2 },
  ];
  assert.equal(baselineOf(samples, '2026-12-28T00:00:00Z'), null);
  assert.equal(baselineOf([{ at: '2026-11-20T00:00:00Z', value: 5 }, ...samples], '2026-12-28T00:00:00Z'), 2.5);
  assert.equal(baselineOf([], '2026-12-28T00:00:00Z'), null);
});
