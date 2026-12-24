// F-216-T09: the list of coding jobs, pure parts: a job's cells in words, the filters in the address, pages put together.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodingRun } from '../src/coding-job-history.ts';
import { jobCells, jobSort, jobsAddress, jobsFilter, jobsQuery, mergeRuns } from '../src/jobs-list.ts';

const rome = { timeZone: 'Europe/Rome', now: new Date('2026-12-22T09:21:00.000Z') };
const run = (over: Partial<CodingRun> = {}): CodingRun => ({
  jobId: 'f-900-t02-ab12cd34',
  worktreeJob: 'f-900-t02-ab12cd34',
  repoId: 'nerv',
  agent: 'claude',
  model: 'claude-opus-5-6',
  stepId: 'F-900-T02',
  started: '2026-12-22T09:12:00.000Z',
  ended: null,
  state: 'running',
  result: 'running',
  tokensSoFar: 41_000,
  tests: { passed: 14, failed: 0 },
  pr: 9001,
  prState: 'open',
  ...over,
});
const cells = (over: Partial<CodingRun> = {}, language: 'en' | 'it' = 'en') => {
  const { agent, started, took, result, pr, tests, tokens, cost, why } = jobCells(run(over), language, rome);
  return [agent, started, took, result.word, pr, tests, tokens, cost, why];
};
const ended = { state: 'completed', result: 'finished', ended: '2026-12-22T09:20:00.000Z' } as const;
const none = { pr: undefined, prState: undefined, tests: undefined, tokensSoFar: undefined };

test('a job as drawn, in both languages', () => {
  const live = ['claude · opus-5-6', 'today 10:12', '9 min so far', 'Running', '#9001 open', '14 passed', '41k'];
  assert.deepEqual(cells(), [...live, 'subscription', '']);
  assert.deepEqual(cells({}, 'it'), [
    'claude · opus-5-6',
    'oggi 10:12',
    '9 min finora',
    'In corso',
    '#9001 aperta',
    '14 superati',
    '41k',
    'abbonamento',
    '',
  ]);
  assert.deepEqual(
    cells({
      ...none,
      state: 'failed',
      result: 'failed',
      started: '2026-12-21T22:40:00.000Z',
      ended: '2026-12-21T22:54:00.000Z',
      agent: 'claude-sdk',
      billing: 'api-credit',
      spend: { tokens: 412_300, costUsd: 0.84 },
      tests: { passed: 12, failed: 2 },
      detail: 'The build stops on a type error.',
    }),
    [
      'claude-sdk · opus-5-6',
      '21 Dec 23:40',
      '14 min',
      'Failed',
      'none',
      '2 failed',
      '412k',
      '$0.84',
      'The build stops on a type error.',
    ],
  );
});

test('what NERV does not know, or did not keep, is said', () => {
  const old = { ...none, ...ended, older: true as const };
  assert.deepEqual(cells(old).slice(4, 8), ['not kept', 'not kept', 'not kept', 'not kept']);
  assert.equal(cells({ ...old, pr: 12 })[4], '#12');
  assert.deepEqual(cells({ ...none, ...ended, agent: 'codex' }).slice(4, 8), [
    'none',
    'none',
    'not known',
    'subscription',
  ]);
  assert.equal(cells({ ...ended, ended: null })[2], 'not known');
});

test('how each agent is paid: an account, a model of this computer, or API credit in dollars', () => {
  const cost = (agent: string, language: 'en' | 'it' = 'en') => cells({ agent }, language)[7];
  assert.deepEqual(
    ['claude', 'codex', 'opencode'].map((a) => cost(a)),
    ['subscription', 'subscription', 'local model'],
  );
  assert.equal(cost('opencode', 'it'), 'modello locale');
  assert.equal(cost('someone'), 'not known');
  assert.equal(cells({ agent: 'claude-sdk', billing: 'api-credit' })[7], 'not known');
});

test('a phone card says in one line what is known, and leaves out the rest', () => {
  const card = (over: Partial<CodingRun>, language: 'en' | 'it' = 'en') => jobCells(run(over), language, rome).known;
  assert.equal(card({}), '#9001 open · 41k tokens · subscription');
  // B-614: claude may count the run before in.
  assert.equal(
    card({ jobId: 'job-1-l0a1b', spend: { tokens: 41_000, costUsd: 0 } }),
    '#9001 open · up to 41k tokens · subscription',
  );
  assert.equal(card({}, 'it'), '#9001 aperta · 41k token · abbonamento');
  assert.equal(card({ ...none, ...ended, agent: 'someone' }), '');
  assert.equal(card({ ...none, ...ended, older: true }), '');
  assert.equal(jobCells(run(none), 'it', rome).pr, 'nessuna');
});

test('only a job that did not finish has a reason, and it stays short', () => {
  assert.equal(cells({ ...ended, detail: 'All good.' })[8], '');
  assert.equal(cells({ ...ended, result: 'no-changes', detail: 'It was done.' })[8], 'It was done.');
  assert.equal(cells({ ...ended, result: 'stopped', interrupted: true })[8], 'NERV stopped while this job ran.');
  assert.equal(cells({ ...ended, result: 'failed', detail: 'word '.repeat(100) })[8]!.length, 300);
});

test('columns sort by time, length, tokens and money, not by their words', () => {
  assert.deepEqual(jobSort(run({ ...ended, spend: { tokens: 900, costUsd: 0.5 }, billing: 'api-credit' }), rome.now), {
    started: Date.parse('2026-12-22T09:12:00.000Z'),
    took: 8 * 60_000,
    tokens: 900,
    cost: 0.5,
  });
  assert.equal(jobSort(run(), rome.now).took, 9 * 60_000);
  assert.deepEqual([jobSort(run({ ...none }), rome.now).tokens, jobSort(run(), rome.now).cost], [-1, 0]);
});

test('the filters stand in the address, and what the address says wrong is left out', () => {
  const all = { q: '', project: '', agent: '', result: '', by: '', period: '30' };
  assert.deepEqual(jobsFilter({}), all);
  const some = { q: 'week', project: 'bricks', agent: 'claude', result: 'failed', by: 'queue', period: '7' };
  assert.deepEqual(jobsFilter(some), some);
  assert.deepEqual(jobsFilter({ result: 'lost', by: 'me', period: '4', other: 'x' }), all);
  assert.deepEqual(jobsAddress({ ...all, q: 'week' }), {
    q: 'week',
    project: null,
    agent: null,
    result: null,
    by: null,
    period: null,
  });
  assert.equal(jobsAddress({ ...all, period: 'all' }).period, 'all');
  assert.equal(
    jobsQuery({ ...all, q: 'a b', result: 'failed' }, rome.now),
    'q=a+b&result=failed&since=2026-11-22T09%3A21%3A00.000Z',
  );
  assert.equal(jobsQuery({ ...all, period: 'all' }, rome.now, 'x~y'), 'before=x%7Ey');
});

test('a search is as long as NERV takes, whether typed or in the address', () => {
  assert.equal(jobsFilter({ q: 'a'.repeat(201) }).q, 'a'.repeat(200));
});

test('a new first page goes on top of the older ones, and a job that left it is gone', () => {
  const at = (n: number) => run({ jobId: `job-${n}`, started: `2026-12-22T09:${String(n).padStart(2, '0')}:00.000Z` });
  const ids = (runs: readonly CodingRun[]) => runs.map((r) => r.jobId);
  const kept = [5, 4, 3, 2, 1].map(at);
  assert.deepEqual(ids(mergeRuns(kept, { runs: [6, 5, 3].map(at), next: 'n' })), [
    'job-6',
    'job-5',
    'job-3',
    'job-2',
    'job-1',
  ]);
  assert.deepEqual(ids(mergeRuns(kept, { runs: [6].map(at) })), ['job-6']);
  assert.deepEqual(mergeRuns(kept, { runs: [] }), []);
});
