// F-216-T03: a coding job's stored actions and data as the job panel says them, in both languages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobSummary } from '../src/coding-job-output.ts';
import type { JobAction } from '../src/job-events.ts';
import { canStop, jobInFocus, jobLines, jobRows, mergeActions, openedJobs, timelineWords } from '../src/job-panel.ts';
import { Store } from '../src/store.ts';

const rome = { timeZone: 'Europe/Rome' };
const at = '2026-12-22T09:12:08.000Z';
let seq = 0;
const action = (over: Partial<JobAction>): JobAction => ({
  seq: ++seq,
  kind: 'command',
  title: 'ls',
  start: at,
  end: at,
  foldKey: 'k',
  ...over,
});
const row = (over: Partial<JobAction>, language: 'en' | 'it' = 'en') => jobRows([action(over)], language, rome)[0]!;

test('each action is a row: what it was on, its result in words, its time to the second', () => {
  const read = row({ kind: 'read', title: 'Read src/a.ts', details: { files: ['src/a.ts'] } });
  assert.deepEqual(
    [read.kind, read.title, read.result, read.time, read.datetime, read.detail],
    ['read', 'src/a.ts', undefined, '10:12:08', at, 'src/a.ts'],
  );
  assert.equal(row({ kind: 'search', title: 'Grep dueDay' }).title, 'dueDay');
  const search = { kind: 'search' as const, title: 'Grep dueDay', details: { files: ['src'] } };
  const found = row({ ...search, result: { files: 5 } });
  assert.deepEqual([found.title, found.result], ['dueDay in src', '5 files']);
  assert.equal(row({ ...search, result: { files: 1 } }).result, '1 file');
  assert.equal(row({ ...search, result: { files: 0 } }, 'it').result, 'nessun file');
  assert.equal(row(search).result, undefined, 'no count is made up');
  const commit = 'git add -A && git commit -qm "Sort the reminders"';
  const git = { title: commit, details: { command: commit }, result: { exitCode: 0 } };
  assert.equal(row({ kind: 'git', ...git }).kind, 'commit');
  assert.equal(row({ kind: 'git', ...git }).title, 'Sort the reminders');
  assert.equal(row({ kind: 'git', ...git }).result, undefined, 'a command that went well needs no word');
  assert.equal(row({ kind: 'git', title: 'git status', result: { exitCode: 0 } }).kind, 'run');
  const create = `gh pr create --title 'Sort the reminders' --fill`;
  const pr = row({ kind: 'pr', title: create, details: { command: create }, result: { exitCode: 0, pr: 9001 } });
  assert.deepEqual([pr.kind, pr.title, pr.result], ['pull-request', 'Sort the reminders', 'opened #9001']);
  assert.equal(row({ kind: 'pr', title: 'gh pr view', result: { exitCode: 0, pr: 9001 } }).result, '#9001');
});

test('a failed command, git action or test run is a problem row that opens to why', () => {
  for (const kind of ['command', 'git', 'pr'] as const) {
    const r = row({ kind, title: 'x', details: { command: 'x', outputTail: 'no\n' }, result: { exitCode: 1 } });
    assert.deepEqual([r.kind, r.result, r.detail], ['error', 'exit 1', '$ x\nno']);
  }
  const failing = [{ name: 'week 1', message: 'expected 1, got 53' }];
  const counts = { exitCode: 1, testsPassed: 12, testsFailed: 1, failing };
  const run = row({ kind: 'test', title: 'npm test', result: counts });
  assert.deepEqual(
    [run.kind, run.result, run.detail],
    ['test-fail', '12 passed, 1 failed', '✗ week 1\n  expected 1, got 53'],
  );
  assert.equal(row({ kind: 'test', result: counts }, 'it').result, '12 superati, 1 fallito');
  assert.equal(row({ kind: 'test', result: { exitCode: 0, testsPassed: 14, testsFailed: 0 } }).result, '14 passed');
  assert.equal(row({ kind: 'test', result: { exitCode: 0 } }).result, undefined, 'no count is made up');
  assert.equal(row({ kind: 'test', result: { exitCode: 2 } }).result, 'exit 2');
});

test('an action that has not ended is running, and a test run is not yet passed', () => {
  const r = row({ kind: 'test', title: 'npm test', end: undefined });
  assert.deepEqual([r.kind, r.running], ['run', true]);
});

test('a new read changes actions in their place and drops those the service dropped', () => {
  const kept = [action({ seq: 1 }), action({ seq: 2, title: 'old' }), action({ seq: 3 })];
  const merged = mergeActions(kept, { earlier: 1, actions: [action({ seq: 4 }), action({ seq: 2, title: 'new' })] });
  assert.deepEqual(
    merged.map((a) => [a.seq, a.title]),
    [
      [2, 'new'],
      [3, 'ls'],
      [4, 'ls'],
    ],
  );
});

test('the header says who runs it, since when, how long and what it bills', () => {
  const job: CodingJobSummary = {
    jobId: 'j',
    worktreeJob: 'j',
    repoId: 'nerv',
    agent: 'claude',
    model: 'opus',
    stepId: 'F-900-T02',
    started: '2026-12-22T09:12:00.000Z',
    state: 'running',
  };
  const now = Date.parse('2026-12-22T09:21:30.000Z');
  assert.deepEqual(jobLines(job, now, 'en', rome), {
    who: 'claude · opus · started 10:12 · 9 min so far',
    cost: 'Claude subscription',
  });
  // Owner 2026-12-22: "tokens in the subscription too": what claude has reported so far, else nothing.
  assert.equal(
    jobLines({ ...job, tokensSoFar: 41_200 }, now, 'en', rome).cost,
    'Claude subscription · 41k tokens so far',
  );
  assert.equal(
    jobLines({ ...job, tokensSoFar: 41_200 }, now, 'it', rome).cost,
    'abbonamento Claude · 41k token finora',
  );
  const done = { ...job, state: 'completed' as const, tokensSoFar: 41_200 };
  for (const [language, words] of [
    ['en', 'Claude subscription · 1 token'],
    ['it', 'abbonamento Claude · 1 token'],
  ] as const)
    assert.equal(jobLines({ ...done, spend: { tokens: 1, costUsd: 0 } }, now, language, rome).cost, words);
  assert.equal(
    jobLines({ ...done, spend: { tokens: 96_000, costUsd: 0 } }, now, 'en', rome).cost,
    'Claude subscription · 96k tokens',
  );
  assert.equal(
    jobLines({ ...done, spend: { tokens: 0, costUsd: 0 } }, now, 'en', rome).cost,
    'Claude subscription · 41k tokens',
  );
  const ended: CodingJobSummary = {
    ...job,
    agent: 'claude-sdk',
    model: null,
    billing: 'api-credit',
    state: 'failed',
    ended: '2026-12-22T10:17:00.000Z',
    spend: { tokens: 412_300, costUsd: 0.84 },
  };
  assert.deepEqual(jobLines(ended, now + 86_400_000, 'it', rome), {
    who: 'claude-sdk · iniziato 22 dic 10:12 · durato 1 h 5 min',
    cost: '$0.84 · 412k token · credito API',
  });
  // F-216-T09: the same words as the job page's Cost. A session NERV only sees can be paid in any way.
  const paid = (agent: string, language: 'en' | 'it' = 'en', external?: true) =>
    jobLines({ ...job, agent, ...(external ? { external } : {}) }, now, language, rome).cost;
  assert.deepEqual([paid('codex'), paid('codex', 'it')], ['Codex subscription', 'abbonamento Codex']);
  assert.deepEqual([paid('opencode'), paid('opencode', 'it')], ['local model', 'modello locale']);
  assert.deepEqual([paid('claude', 'en', true), paid('codex', 'en', true), paid('other')], ['', '', '']);
});

test('the running jobs open, up to three; a page with fewer than two open shows ended ones too', () => {
  const job = (jobId: string, state: CodingJobSummary['state'], external?: true): CodingJobSummary => ({
    jobId,
    worktreeJob: jobId,
    repoId: 'nerv',
    agent: 'claude',
    model: null,
    stepId: null,
    started: at,
    state,
    ...(external ? { external } : {}),
  });
  const jobs = [job('x', 'running', true), job('done', 'completed'), job('a', 'running'), job('old', 'failed')];
  assert.deepEqual(openedJobs([], jobs, jobs), ['a', 'done']);
  assert.deepEqual(openedJobs([], jobs), [], 'what the owner closed stays closed');
  const many = ['a', 'b', 'c', 'd'].map((id) => job(id, 'running'));
  assert.deepEqual(openedJobs([], many, many), ['a', 'b', 'c']);
  assert.deepEqual(openedJobs(['a', 'b', 'c', 'd'], many), ['b', 'c', 'd'], 'a fourth folds the one opened first');
});

test("F-216-T10: Misato's chat stays about the job the owner opened, also when another one opens by itself", () => {
  assert.equal(jobInFocus(['a', 'b'], ['a']), 'a', 'A is open, B starts');
  assert.equal(jobInFocus(['b', 'a', 'c'], ['a', 'c']), 'c', 'of two opened by hand, the last');
  assert.equal(jobInFocus(['b'], ['a']), 'b', 'the one opened by hand is closed or gone');
  assert.equal(jobInFocus(['new', 'mid', 'old'], []), 'new', 'three running at page load: the newest');
  assert.equal(jobInFocus(['a', 'b'], []), 'a', 'nobody opened one: a new one does not take over');
  assert.equal(jobInFocus([], ['a']), undefined);
});

test('the job list gives a job its step title, and once it ended its end and what it spent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-panel-'));
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
  writeFileSync(join(repo, 'docs/work/tasks/F-900-T02.json'), JSON.stringify({ title: 'Sort the reminders' }));
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a');
  const store = new Store(':memory:', undefined, { home: root });
  try {
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async () => ({ testPassed: true, testSummary: 'ok', tokens: 412_300, costUsd: 0.84 }),
      notify: () => {},
    });
    const { jobId } = jobs.start(
      { repoId: 'sample', agent: 'claude', prompt: 'p', stepId: 'F-900-T02' },
      store.ledger.openSortie('owner', 'x', 'trusted'),
    );
    const [running] = jobs.list();
    assert.deepEqual([running!.title, running!.ended, running!.spend], ['Sort the reminders', undefined, undefined]);
    await jobs.settled(jobId);
    const [done] = jobs.list();
    assert.ok(Date.parse(done!.ended!) >= Date.parse(done!.started));
    assert.deepEqual(done!.spend, { tokens: 412_300, costUsd: 0.84 });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the timeline’s Italian words say what Bricks counts: updates with what matters in them, and each kind of end', () => {
  const words = timelineWords('it') as {
    added: (n: number, what: string) => string;
    summary: (n: number, of: { failed: number; waiting: number; running: number }) => string;
  };
  assert.equal(words.added(1, 'Comando npm test'), 'Comando npm test');
  assert.equal(words.added(3, 'Errore a; Errore b'), '3 novità: Errore a; Errore b');
  assert.equal(words.summary(1, { failed: 0, waiting: 0, running: 0 }), '1 azione');
  assert.equal(
    words.summary(9, { failed: 2, waiting: 1, running: 1 }),
    '9 azioni, 2 non riuscite, 1 in attesa di te, 1 in corso',
  );
});

test('B-614: a job that waits for its usage limit says when it goes on, and can be stopped', () => {
  const now = Date.parse('2026-12-22T09:30:00.000Z');
  const job: CodingJobSummary = {
    jobId: 'job-1',
    worktreeJob: 'job-1',
    repoId: 'sample',
    agent: 'claude',
    model: null,
    stepId: null,
    started: '2026-12-22T09:12:00.000Z',
    ended: '2026-12-22T09:21:00.000Z',
    state: 'failed',
  };
  const resumed = { ...job, jobId: 'job-1-l0a1b', spend: { tokens: 96_000, costUsd: 1 } };
  assert.equal(jobLines(resumed, now, 'en', rome).cost, 'Claude subscription · up to 96k tokens');
  assert.equal(
    jobLines({ ...resumed, spend: undefined, tokensSoFar: 9000 } as CodingJobSummary, now, 'en', rome).cost,
    'Claude subscription · 9k tokens',
    'what it streamed itself is its own',
  );
  const waits = { ...job, goesOn: '2026-12-22T11:00:00.000Z' };
  assert.match(jobLines(waits, now, 'en', rome).who, / · goes on after 12:00$/);
  assert.match(jobLines(waits, now, 'it', rome).who, / · riprende dopo le 12:00$/);
  assert.match(
    jobLines({ ...waits, goesOn: '2026-12-23T11:00:00.000Z' }, now, 'it', rome).who,
    / · riprende dopo il 23 \S+ alle 12:00$/,
  );
  assert.deepEqual(
    [job, waits, { ...job, state: 'running' as const }, { ...waits, external: true as const }].map(canStop),
    [false, true, true, false],
  );
});
