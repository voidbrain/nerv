// F-216-T17: the job panel's words: one short state, the review's state in words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodingJobSummary } from '../src/coding-job-output.ts';
import { resultOf } from '../src/job-page.ts';
import { jobResultOf, reviewWord } from '../src/job-panel.ts';
import { messages } from '../web/src/i18n.ts';

test('when the PR cannot be read, one sentence says landing and updating are out and approving is not', () => {
  assert.equal(
    messages.en.prUnavailable,
    'The PR’s state cannot be read now, so it cannot be landed or updated here; approving it still works.',
  );
  assert.equal(
    messages.it.prUnavailable,
    'Lo stato della PR non è leggibile ora: qui non si può unire né aggiornare; approvarla funziona ancora.',
  );
});

const job = (over: Partial<CodingJobSummary>): CodingJobSummary => ({
  jobId: 'j1',
  worktreeJob: 'j1',
  repoId: 'nerv',
  agent: 'claude',
  model: null,
  stepId: null,
  started: '2026-12-22T09:00:00.000Z',
  state: 'completed',
  ...over,
});

test('the panel says one of five words, the same as the list and the page of a job', () => {
  const said = (over: Partial<CodingJobSummary>, language: 'en' | 'it' = 'en') =>
    resultOf({ result: jobResultOf(job(over)) }, language).word;
  assert.equal(said({ state: 'running' }), 'Running');
  assert.equal(said({ state: 'completed' }), 'Finished');
  assert.equal(said({ state: 'cancelled' }), 'Stopped');
  assert.equal(said({ state: 'not_started' }), 'Failed');
  assert.equal(said({ state: 'failed' }), 'Failed');
  assert.equal(said({ state: 'completed', result: 'no-changes' }), 'No changes');
  assert.equal(said({ state: 'completed', result: 'failed' }), 'Failed', 'it ran to its end with failing tests');
  assert.equal(said({ state: 'completed', result: 'failed' }, 'it'), 'Fallito');
  assert.equal(said({ state: 'cancelled' }, 'it'), 'Fermato');
  assert.equal(jobResultOf(job({ state: 'completed', result: 'running' })), 'finished', 'a stale result gives way');
});

test('a review is a comment, approved, or asks for changes; never GitHub’s inner word', () => {
  assert.deepEqual(
    ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED'].map((s) => reviewWord(s, 'en')),
    ['comment', 'approved', 'asks for changes'],
  );
  assert.deepEqual(
    ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED'].map((s) => reviewWord(s, 'it')),
    ['commento', 'approvata', 'chiede modifiche'],
  );
  assert.equal(reviewWord('DISMISSED', 'en'), 'dismissed', 'another one is lowercased, with no underscores');
  assert.equal(reviewWord('', 'en'), '');
});
