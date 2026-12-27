// F-216-T10: what a coding job came to, as its page says it: one word, the facts in tiles, and what is not known in words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodingRun } from '../src/coding-job-history.ts';
import { jobFacts, jobOffers, resultOf } from '../src/job-page.ts';

const rome = { timeZone: 'Europe/Rome', now: new Date('2026-12-23T10:00:00.000Z') };
const run = (over: Partial<CodingRun> = {}): CodingRun => ({
  jobId: 'f-900-t02-ab12cd34',
  worktreeJob: 'f-900-t02-ab12cd34',
  repoId: 'nerv',
  agent: 'claude',
  model: 'opus',
  stepId: 'F-900-T02',
  started: '2026-12-22T09:12:00.000Z',
  ended: '2026-12-22T09:34:00.000Z',
  state: 'completed',
  result: 'finished',
  actor: { kind: 'agent', agent: 'claude', onBehalfOf: 'owner' },
  spend: { tokens: 96_000, costUsd: 0 },
  tests: { passed: 212, failed: 0 },
  filesChanged: 5,
  lines: { added: 37, removed: 49 },
  pr: 9001,
  prUrl: 'https://github.com/example/nerv/pull/9001',
  prState: 'merged',
  prEnded: '2026-12-22T10:02:00.000Z',
  ...over,
});
const facts = (over: Partial<CodingRun> = {}, language: 'en' | 'it' = 'en') =>
  jobFacts(run(over), language, rome).map(({ label, value, detail }) => [label, value, detail]);
const without = (...keys: (keyof CodingRun)[]) => Object.fromEntries(keys.map((k) => [k, undefined]));

test('a job as drawn: its PR, tests, files, time, cost and who started it, in both languages', () => {
  assert.deepEqual(facts(), [
    ['PR', '#9001 merged', '22 Dec 11:02'],
    ['Tests', '212 passed', 'none failed'],
    ['Files changed', '5', '+37 −49'],
    ['Took', '22 min', '22 Dec 10:12 to 10:34'],
    ['Cost', 'Subscription', '96k tokens · Claude'],
    ['Started by', 'You', 'by hand'],
  ]);
  assert.deepEqual(facts({}, 'it'), [
    ['PR', '#9001 unita', '22 dic 11:02'],
    ['Test', '212 superati', 'nessuno fallito'],
    ['File modificati', '5', '+37 −49'],
    ['Durata', '22 min', '22 dic 10:12 - 10:34'],
    ['Costo', 'Abbonamento', '96k token · Claude'],
    ['Avviato da', 'Te', 'a mano'],
  ]);
  // On the phone the long word would break: the tokens stand large there.
  const cost = jobFacts(run(), 'en', rome)[4]!;
  assert.deepEqual(cost.narrow, { value: '96k tokens', detail: 'Claude subscription' });
});

test('a failed job on API credit that a queue started', () => {
  const over = {
    ...without('pr', 'prUrl', 'prState', 'prEnded'),
    result: 'failed' as const,
    billing: 'api-credit' as const,
    spend: { tokens: 412_300, costUsd: 0.84 },
    tests: { passed: 12, failed: 2 },
    queue: 2,
    batch: 3,
  };
  const all = facts(over);
  assert.deepEqual(all[0], ['PR', 'none', 'NERV opened none']);
  assert.deepEqual(facts({ ...over, pushed: false })[0], ['PR', 'none', 'nothing pushed']);
  assert.deepEqual(all[1], ['Tests', '2 failed', '12 passed']);
  assert.deepEqual(all[4], ['Cost', '$0.84', '412k tokens · API credit']);
  assert.deepEqual(all[5], ['Started by', 'Queue 2', 'batch 3']);
  assert.equal(facts({ prState: 'open' })[0]![1], '#9001 open');
});

test('what NERV does not know is said, never a zero or an empty tile', () => {
  const unknown = without('tests', 'filesChanged', 'lines', 'spend');
  const all = facts(unknown);
  assert.deepEqual(all[1], ['Tests', 'not known', 'no report']);
  assert.deepEqual(all[2], ['Files changed', 'not known', '']);
  assert.deepEqual(all[4], ['Cost', 'not known', '']);
  const old = facts({ ...unknown, older: true });
  assert.deepEqual([old[1]![1], old[2]![1], old[4]![1]], ['not kept', 'not kept', 'not kept']);
  assert.deepEqual(facts({ filesChanged: 0, lines: { added: 0, removed: 0 } })[2], ['Files changed', '0', '']);
  // NERV hands no agent a key: codex runs on its own account, opencode on a model of this computer.
  // B-614: a run that went on after a usage limit: claude may count the run before in.
  const resumed = { jobId: 'f-900-t02-ab12cd34-l0a1b' };
  assert.deepEqual(facts(resumed)[4], ['Cost', 'Subscription', 'up to 96k tokens · Claude']);
  assert.deepEqual(facts(resumed, 'it')[4], ['Costo', 'Abbonamento', 'fino a 96k token · Claude']);
  assert.deepEqual(facts({ agent: 'codex' })[4], ['Cost', 'Subscription', '96k tokens · Codex']);
  assert.deepEqual(facts({ agent: 'opencode' })[4], ['Cost', 'Local model', '96k tokens']);
  assert.deepEqual(facts({ agent: 'opencode' }, 'it')[4], ['Costo', 'Modello locale', '96k token']);
  const narrow = (agent: string) => jobFacts(run({ agent }), 'en', rome)[4]!.narrow;
  assert.deepEqual(narrow('codex'), { value: '96k tokens', detail: 'Codex subscription' });
  assert.deepEqual(narrow('opencode'), { value: '96k tokens', detail: 'Local model' });
  // Over midnight both days are named; another run's end is unknown.
  assert.equal(facts({ ended: '2026-12-22T23:30:00.000Z' })[3]![2], '22 Dec 10:12 to 23 Dec 00:30');
  assert.deepEqual(facts({ ended: null })[3], ['Took', 'not known', 'from 22 Dec 10:12']);
});

test('one word a result, with its icon', () => {
  const said = (over: Partial<CodingRun>, language: 'en' | 'it' = 'en') => resultOf(run(over), language);
  assert.deepEqual(said({}), { word: 'Finished', icon: 'check', tone: 'ok' });
  assert.deepEqual(said({ result: 'no-changes' }), { word: 'No changes', icon: 'minus', tone: 'neutral' });
  assert.deepEqual(said({ result: 'failed' }), { word: 'Failed', icon: 'error', tone: 'danger' });
  assert.deepEqual(said({ result: 'stopped' }), { word: 'Stopped', icon: 'stop', tone: 'neutral' });
  assert.deepEqual(said({ result: 'running' }), { word: 'Running', icon: 'play', tone: 'accent' });
  assert.deepEqual(
    (['finished', 'no-changes', 'failed', 'stopped', 'running'] as const).map((result) => said({ result }, 'it').word),
    ['Finito', 'Nessuna modifica', 'Fallito', 'Fermato', 'In corso'],
  );
});

test('F-216-T11: an ended job offers what NERV can still do with it', () => {
  const retry = { repoId: 'nerv', agent: 'claude', prompt: 'p' };
  const offered = (over: Partial<CodingRun>) => {
    const o = jobOffers(run(over));
    return [!!o.retry, o.ask];
  };
  const failed = { state: 'failed', result: 'failed', ...without('pr', 'prUrl', 'prState', 'prEnded') } as const;
  assert.deepEqual(offered({}), [false, false], 'finished and merged');
  assert.deepEqual(offered({ prState: 'open' }), [false, true]);
  assert.deepEqual(offered({ ...failed, retry }), [true, true]);
  assert.deepEqual(offered({ ...failed, retry, noFolder: true }), [true, false]);
  assert.deepEqual(offered({ ...failed }), [false, true], 'NERV does not know what it was started with');
  assert.deepEqual(offered({ ...failed, state: 'running', result: 'running' }), [false, false], 'it has Stop');
});
