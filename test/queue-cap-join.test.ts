// F-213-T06 across the join (review of #2176): the total dollar cap set in a queue's settings reaches the claude-sdk
// runner through the Store; once the run's spend reaches it, the step is refused (naming the cap and the spend) and
// the next step of the queue is refused too: no SDK call, no worktree. Spend from an earlier run on the same queue
// number does not count. A temporary home; invented data only; never the real API.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { batchBrief } from '../src/batch-brief.ts';
import { ApiCreditSpend } from '../src/claude-sdk-runner.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { localDay } from '../src/chronicle.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const STEPS = ['alpha:F-001-T01', 'alpha:F-001-T02'];

it(
  'F-213-T06: the queue settings’ cap reaches the runner through the Store; after a refusal no new step starts',
  { skip: process.platform === 'win32' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-f213t06-'));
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
        apiCredit: { jobUsd: 1, dayUsd: 50 },
      }),
    );
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    try {
      const spend = new ApiCreditSpend(store.db);
      // An earlier Q-01 run's spend, before this run's cap was set: it does not count.
      spend.settle(spend.reserve('2026-12-20', 9, undefined, 1), 9);
      await new Promise((done) => setTimeout(done, 5));
      const capSince = Date.now();
      // This run's own spend: $1.80 of its $2 cap, so less than a job's floor is left.
      spend.settle(spend.reserve('2026-12-20', 1.8, undefined, 1), 1.8);
      store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude-sdk', model: 'default', start: 'now', capUsd: 2, capSince }],
      });
      const q = store.queues();
      const b = q.freeze(1, STEPS);
      const card: StartBatchCard = {
        queue: 1,
        batch: b.batch,
        frozen: b.frozen,
        template: QUEUE_PROMPT,
        brief: batchBrief(b),
        steps: STEPS.map((step) => ({ step, repo: 'alpha', runner: 'claude-sdk', model: 'default' })),
      };
      const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
      const sortieId = store.ledger.openSortie('owner', 'Queue A, batch 1', 'trusted');
      const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
      q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
      assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);
      for (const step of STEPS) {
        const out = store.queueStartStep({ queue: 1, batch: b.batch, step, approval: res.approvalId! });
        if (out.state === 'running') await store.codingJobs!.settled((out as { jobId: string }).jobId);
        const job = store.codingJobs!.list().find((j) => j.stepId === step.split(':')[1]);
        assert.ok(job, `a job record for ${step}`);
        assert.equal(job.state, 'not_started', `${step} did not start`);
      }
      // Both refusals name this run's cap and its own spend ($1.80, not the earlier run's $9 on top).
      assert.deepEqual(
        q.grants.jobs(1, b.batch).map((j) => [j.step, j.reason]),
        STEPS.map((step) => [step, 'not_started: Not started: Q-01 reached its cap of $2.00 ($1.80 used).']),
      );
      assert.equal(existsSync(join(home, 'repos', 'alpha.worktrees')), false, 'no worktree was made');
    } finally {
      store.close();
    }
  },
);

it(
  'F-268-T05: a job the day’s credit refuses says so through the Store, so its step can wait for the credit',
  { skip: process.platform === 'win32' },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-f268t05-'));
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
        apiCredit: { jobUsd: 1, dayUsd: 5 },
      }),
    );
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    try {
      const spend = new ApiCreditSpend(store.db);
      const today = localDay(new Date().toISOString(), 'Europe/Rome');
      spend.settle(spend.reserve(today, 5), 5);
      store.forecastSettings().save({
        queues: 1,
        runs: [{ runner: 'claude-sdk', model: 'default', start: 'now' }],
      });
      const q = store.queues();
      const b = q.freeze(1, STEPS);
      const card: StartBatchCard = {
        queue: 1,
        batch: b.batch,
        frozen: b.frozen,
        template: QUEUE_PROMPT,
        brief: batchBrief(b),
        steps: STEPS.map((step) => ({ step, repo: 'alpha', runner: 'claude-sdk', model: 'default' })),
      };
      const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
      const sortieId = store.ledger.openSortie('owner', 'Queue A, batch 1', 'trusted');
      const res = store.runAction(sortieId, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
      q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
      assert.equal(store.decide(res.approvalId!, 'approve', 'owner').error, undefined);
      const out = store.queueStartStep({ queue: 1, batch: b.batch, step: STEPS[0]!, approval: res.approvalId! });
      assert.equal(out.state, 'running');
      await store.codingJobs!.settled((out as { jobId: string }).jobId);
      const job = q.grants.jobs(1, b.batch)[0]!;
      assert.equal(job.cause, 'day-credit');
      assert.match(job.reason ?? '', /daily API-credit cap of \$5\.00 is reached/);
      assert.equal(existsSync(join(home, 'repos', 'alpha.worktrees')), false, 'no worktree was made');
    } finally {
      store.close();
    }
  },
);
