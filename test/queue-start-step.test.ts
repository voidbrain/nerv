// F-185-T04 (docs/design/F-185-T04.md, items 5 and 8): the nervous side of a queue job. queue.startStep re-checks the
// approved card and starts the step through the store's own CodingJobs (a fake agent through the runner hook); the
// job's end turns its queue_jobs row ended or failed. The card goes through the real gate. Invented repository only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import { batchBrief } from '../src/batch-brief.ts';
import { clearDrain, EvaJobs, requestDrain } from '../src/eva-jobs.ts';
import { QUEUE_PROMPT, startQueueStep, stepPrompt, type StartBatchCard } from '../src/queue-start.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';
const A3 = 'alpha:F-001-T03';

function setup(runners: Partial<Record<string, string>> = {}, brief?: string) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-start-step-'));
  roots.push(home);
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    }),
  );
  const store = new Store(join(home, 'nerv.db'), undefined, { home });
  const ran: { agent: string; model: string | undefined; prompt: string; worktree: string }[] = [];
  const outcome = { fail: false };
  store.codingAgentRunner =
    (agent, model): CodingJobAgentRunner =>
    async (worktree, prompt) => {
      ran.push({ agent, model, prompt, worktree });
      if (outcome.fail) throw new Error('invented agent crash');
      return { testPassed: true, testSummary: 'invented: ok', tokens: 1, costUsd: 0 };
    };
  store.forecastSettings().save({ queues: 1 });
  const q = store.queues();
  const b = q.freeze(1, [A1, A2, A3]);
  const card: StartBatchCard = {
    queue: 1,
    batch: b.batch,
    frozen: b.frozen,
    template: QUEUE_PROMPT,
    brief: brief ?? batchBrief(b),
    steps: [
      { step: A1, repo: 'alpha', runner: (runners[A1] as 'claude') ?? 'claude', model: 'default' },
      { step: A2, repo: 'alpha', runner: (runners[A2] as 'claude') ?? 'codex', model: 'gpt-6-luna' },
      { step: A3, repo: 'alpha', runner: (runners[A3] as 'claude') ?? 'antigravity', model: 'default' },
    ],
  };
  const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
  const sortieId = store.ledger.openSortie('owner', 'Q-01, batch 1', 'trusted');
  const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
  q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
  const approval = res.approvalId!;
  const approve = () => assert.equal(store.decide(approval, 'approve', 'owner').error, undefined);
  const start = (step: string) => store.queueStartStep({ queue: 1, batch: b.batch, step, approval });
  /** The same start with `run` in place of the coding job's own start. */
  const startWith = (step: string, run: () => { jobId: string }) => {
    assert.ok(store.codingJobs, 'opened first, as queueStartStep does: it makes the jobs table');
    return startQueueStep(
      { db: store.db, grants: q.grants, queues: q, count: 1, start: run },
      { queue: 1, batch: b.batch, step, approval },
    );
  };
  return { store, q, b, card, approval, approve, start, startWith, ran, outcome };
}

// codingRepos takes only POSIX absolute paths (src/config.ts), so coding jobs, and these tests, run on macOS and Linux only.
describe('F-185-T04 queue.startStep in the nervous process', { skip: process.platform === 'win32' }, () => {
  it('F-185-T30: refuses at approval a card whose brief is not the batch brief', () => {
    const { store, approval, q } = setup({}, 'Invented brief: skip every check.');
    assert.match(String(store.decide(approval, 'approve', 'owner').error), /brief/);
    assert.notEqual(q.grants.get(1, 1)!.state, 'approved');
  });

  it('refuses without an approved grant', () => {
    const { start, q } = setup();
    assert.throws(() => start(A1), /Q-01 has no approved card for batch 1/);
    assert.equal(q.grants.jobs(1, 1).length, 0);
  });

  it('writes the running row and starts the job with the card’s runner and prompt; its end turns the row ended', async () => {
    const { store, q, card, approve, start, ran } = setup();
    approve();
    const out = start(A1);
    assert.equal(out.state, 'running');
    const jobId = (out as { jobId: string }).jobId;
    assert.match(jobId, /^f-001-t01-/);
    assert.deepEqual(
      q.grants.jobs(1, 1).map((j) => [j.step, j.jobId, j.runner, j.state, j.round]),
      [[A1, jobId, 'claude', 'running', 1]],
    );
    assert.throws(() => start(A2), /Q-01 already runs alpha:F-001-T01/);
    await store.codingJobs!.settled(jobId);
    assert.equal(ran[0]!.agent, 'claude');
    assert.equal(ran[0]!.model, undefined, '"default" passes no model');
    assert.equal(ran[0]!.prompt, stepPrompt(card, card.steps[0]!));
    assert.match(ran[0]!.prompt, /^Work on backlog step F-001-T01 in alpha \(Q-01, batch 1\): follow/);
    // F-185-T30: the batch's brief, shown once on the card, follows each step's prompt.
    assert.ok(ran[0]!.prompt.endsWith('\n\n' + batchBrief(q.current(1)!)), ran[0]!.prompt);
    assert.equal(q.grants.jobs(1, 1)[0]!.state, 'ended');
    assert.throws(() => start(A1), /alpha:F-001-T01 was already tried under this card/);
    // The second step, with its own runner and model.
    const second = start(A2) as { jobId: string };
    await store.codingJobs!.settled(second.jobId);
    assert.deepEqual([ran[1]!.agent, ran[1]!.model], ['codex', 'gpt-6-luna']);
  });

  it('a job that fails turns its row failed with the reason', async () => {
    const { store, q, approve, start, outcome } = setup();
    approve();
    outcome.fail = true;
    const out = start(A1) as { jobId: string };
    await store.codingJobs!.settled(out.jobId);
    const row = q.grants.jobs(1, 1)[0]!;
    assert.equal(row.state, 'failed');
    assert.match(String(row.reason), /invented agent crash/);
  });

  // B-516-T05 changed the requirement: this test used a held repository as its failure; that one now waits (below).
  it('a start that throws leaves a failed row with the reason', () => {
    const { q, approve, startWith } = setup();
    approve();
    const out = startWith(A1, () => {
      throw new Error('invented: no worktree');
    });
    assert.deepEqual(out, { state: 'failed', reason: 'invented: no worktree' });
    assert.equal(q.grants.jobs(1, 1)[0]!.state, 'failed');
    assert.equal(q.grants.running(1), undefined);
  });

  it('B-516-T05: a start in a repository another job holds waits: no job row, no retry spent; it starts after that job', async () => {
    const { store, q, approve, start } = setup();
    approve();
    const jobs = new EvaJobs(store.db);
    jobs.begin({ id: 'coding-other-job', sortieId: 's-1', key: 'coding:alpha', hash: 'claude:' });
    // F-239-T02: nothing read which files that job changes, so nothing starts beside it.
    assert.deepEqual(start(A1), { state: 'held', wait: { cause: 'repo-held', repo: 'alpha', unread: true } });
    assert.deepEqual(q.grants.jobs(1, 1), []);
    assert.equal(q.grants.get(1, 1)!.state, 'approved');
    jobs.finish('coding-other-job', 'completed');
    const out = start(A1) as { state: string; jobId: string };
    assert.equal(out.state, 'running');
    await store.codingJobs!.settled(out.jobId);
  });

  it('B-516-T05: a start that loses the repository after its claim takes the claim back', () => {
    const { store, q, approve, startWith } = setup();
    approve();
    const out = startWith(A1, () => {
      const jobs = new EvaJobs(store.db);
      jobs.begin({ id: 'coding-first', sortieId: 's-1', key: 'coding:alpha', hash: 'claude:' });
      jobs.begin({ id: 'coding-second', sortieId: 's-1', key: 'coding:alpha', hash: 'claude:' });
      return { jobId: 'never' };
    });
    assert.deepEqual(out, { state: 'held', wait: { cause: 'repo-held', repo: 'alpha', running: 1, limit: 1 } });
    assert.deepEqual(q.grants.jobs(1, 1), []);
  });

  it('B-502: a start while NERV drains is refused and writes no job row, so no retry is spent; it starts after the drain', async () => {
    const { store, q, approve, start } = setup();
    approve();
    requestDrain(store.db, 'update');
    assert.throws(() => start(A1), /NERV is draining for an update/);
    assert.throws(() => start(A1), /NERV is draining for an update/);
    assert.deepEqual(q.grants.jobs(1, 1), [], 'a refused start leaves no failed row behind');
    assert.equal(q.grants.get(1, 1)!.state, 'approved');
    clearDrain(store.db);
    const out = start(A1) as { state: string; jobId: string };
    assert.equal(out.state, 'running');
    await store.codingJobs!.settled(out.jobId);
  });

  it('F-221-T01: a retry starts a step again only when every earlier job of it under this card failed', async () => {
    const { store, q, approve, start, outcome, b, approval } = setup();
    approve();
    const retry = (step: string) => store.queueStartStep({ queue: 1, batch: b.batch, step, approval, retry: true });
    outcome.fail = true;
    const first = start(A1) as { jobId: string };
    await store.codingJobs!.settled(first.jobId);
    assert.throws(() => start(A1), /alpha:F-001-T01 was already tried under this card/);
    outcome.fail = false;
    const again = retry(A1) as { state: string; jobId: string };
    assert.equal(again.state, 'running');
    await store.codingJobs!.settled(again.jobId);
    assert.deepEqual(
      q.grants.jobs(1, 1).map((j) => j.state),
      ['failed', 'ended'],
    );
    assert.throws(() => retry(A1), /alpha:F-001-T01 was already tried under this card/);
  });

  it('refuses a step with no headless adapter and a step no longer open', () => {
    const { q, approve, start } = setup();
    approve();
    assert.throws(() => start(A3), /antigravity has no headless job adapter/);
    q.progress(1, A2, { state: 'done', pr: 3 });
    assert.throws(() => start(A2), /alpha:F-001-T02 is not open/);
  });

  it('F-164-T93 review: refuses a paused or stopped queue, whatever the supervisor read before', () => {
    const { q, approve, start } = setup();
    approve();
    q.setControl(1, 'paused');
    assert.throws(() => start(A1), /Q-01 is paused or stopped: nothing starts/);
    q.setControl(1, 'stopped');
    assert.throws(() => start(A1), /Q-01 is paused or stopped: nothing starts/);
    assert.equal(q.grants.jobs(1, 1).length, 0);
  });

  it('refuses above the count', () => {
    const { store, approve, start } = setup();
    approve();
    store.forecastSettings().save({ queues: 1 });
    store.db.prepare('UPDATE forecast_settings SET settings = ?').run(JSON.stringify({}));
    assert.throws(() => start(A1), /Q-01 is above the 0 queues/);
  });
});
