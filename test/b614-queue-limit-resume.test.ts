// B-614: a queue's job that stopped at its usage limit goes on when its queue starts the step again, under all that holds
// a start of the queue. The store's own queue start and coding jobs, a fake agent, an invented repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { batchBrief, jobBrief } from '../src/batch-brief.ts';
import type { CodingJobAgentRunner } from '../src/coding-job.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { afterRunFailure } from '../src/queue-health.ts';
import { QUEUE_PROMPT, type StartBatchCard } from '../src/queue-start.ts';
import { runSessionLimitTick } from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';

const roots: string[] = [];
const stores: Store[] = [];
after(() => {
  for (const s of stores) s.close();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const A1 = 'alpha:F-001-T01';
const A2 = 'alpha:F-001-T02';

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b614-queue-'));
  roots.push(home);
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ port: 4317, codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }] }),
  );
  const ran: { agent: string; resume: string | undefined; worktree: string; prompt: string }[] = [];
  let resetAt = Date.now() - 1000;
  const open = () => {
    const store = new Store(join(home, 'nerv.db'), undefined, { home });
    stores.push(store);
    store.codingAgentRunner =
      (agent, _model, options): CodingJobAgentRunner =>
      async (worktree, prompt) => {
        ran.push({ agent, resume: options?.resume, worktree, prompt });
        const out = { testSummary: 'invented', tokens: 1, costUsd: 0.5 };
        return options?.resume || agent !== 'claude'
          ? { ...out, testPassed: true }
          : { ...out, testPassed: false, limit: { sessionId: `sess-q${ran.length}x`, resetAt } };
      };
    return store;
  };
  const store = open();
  store.forecastSettings().save({ queues: 1 });
  store.queues().freeze(1, [A1, A2]);
  /** The owner approves a card for the batch with every step on `runner`; returns how its steps start. */
  const approve = (on: Store, runner: 'claude' | 'codex' = 'claude', told: { note?: string; brief?: string } = {}) => {
    const q = on.queues();
    const b = q.current(1)!;
    const card: StartBatchCard = {
      queue: 1,
      batch: b.batch,
      frozen: b.frozen,
      template: QUEUE_PROMPT,
      brief: told.brief ?? batchBrief(b),
      steps: [A1, A2].map((step) => ({
        step,
        repo: 'alpha',
        runner,
        model: 'default',
        ...(told.note ? { note: told.note } : {}),
      })),
    };
    const grant = q.grants.propose(1, b.batch, b.frozen, card.steps)!;
    const sortie = on.ledger.openSortie('owner', 'Q-01, batch 1', 'trusted');
    const res = on.runAction(sortie, { tool: 'queue.start_batch', args: { ...card }, stage: 'production' });
    q.grants.setApproval(1, b.batch, grant.round, res.approvalId!);
    assert.equal(on.decide(res.approvalId!, 'approve', 'owner').error, undefined);
    return (step: string, retry = true) =>
      on.queueStartStep({ queue: 1, batch: b.batch, step, approval: res.approvalId!, ...(retry ? { retry } : {}) });
  };
  const rows = (on = store) =>
    on
      .queues()
      .grants.jobs(1, 1)
      .map((j) => [j.jobId, j.state, j.cause]);
  /** Runs the first step to its limit; returns its job. */
  const limited = async (start: ReturnType<typeof approve>) => {
    const { jobId } = start(A1, false) as { jobId: string };
    await store.codingJobs!.settled(jobId);
    assert.deepEqual(rows(), [[jobId, 'failed', 'session-resume']]);
    return jobId;
  };
  const settle = async (on: Store) => {
    for (const r of on.codingJobs!.list()) await on.codingJobs!.settled(r.jobId);
  };
  return { store, open, approve, limited, rows, settle, ran, later: () => (resetAt = Date.now() + 3_600_000) };
}

describe('B-614 a queue’s job goes on after its usage limit', { skip: process.platform === 'win32' }, () => {
  it('when the queue starts its step again: the same job and row, in its session and worktree', async () => {
    const s = setup();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    assert.deepEqual(start(A1), { state: 'running', jobId });
    assert.deepEqual(s.rows(), [[jobId, 'running', null]]);
    assert.throws(() => start(A2), /already runs/);
    await s.settle(s.store);
    assert.deepEqual(s.rows(), [[jobId, 'ended', null]]);
    assert.deepEqual(
      s.ran.map((r) => r.resume),
      [undefined, 'sess-q1x'],
    );
    assert.equal(s.ran[1]!.worktree, s.ran[0]!.worktree);
    assert.throws(() => start(A1), /already tried/);
  });

  it('never by the pass that resumes sessions, whose queue may be paused', async () => {
    const s = setup();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    s.store.queues().setControl(1, 'paused');
    await runSessionLimitTick(s.store.sessionLimits, s.store.resumeIntents, {
      owner: 'test',
      jobs: s.store.codingJobs!,
      notify: () => assert.fail('nothing to tell'),
    });
    assert.throws(() => start(A1), /paused or stopped/);
    assert.deepEqual(s.rows(), [[jobId, 'failed', 'session-resume']]);
    assert.equal(s.ran.length, 1);
  });

  it('not before its reset, nor without a card that holds', async () => {
    const s = setup();
    s.later();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    assert.throws(() => start(A1), /waits for its usage limit/);
    s.store.queues().grants.end(1, 1, 'invented end');
    assert.throws(() => start(A1), /no approved card/);
    assert.deepEqual(s.rows(), [[jobId, 'failed', 'session-resume']]);
  });

  it('after a restart of NERV, under the next card of the batch', async () => {
    const s = setup();
    const jobId = await s.limited(s.approve(s.store));
    const next = s.open();
    next.recoverQueues();
    assert.equal(next.queues().grants.get(1, 1)!.state, 'interrupted');
    assert.deepEqual(s.approve(next)(A1), { state: 'running', jobId });
    await s.settle(next);
    assert.deepEqual(s.rows(next), [[jobId, 'ended', null]]);
    assert.equal(s.ran[1]!.resume, 'sess-q1x');
  });

  it('not when the card now names another agent: the step starts in a new job, and the old one never goes on', async () => {
    const s = setup();
    const jobId = await s.limited(s.approve(s.store));
    const next = s.open();
    next.recoverQueues();
    const out = s.approve(next, 'codex')(A1, false) as { jobId: string };
    assert.notEqual(out.jobId, jobId);
    await s.settle(next);
    assert.deepEqual(
      s.ran.map((r) => [r.agent, r.resume]),
      [
        ['claude', undefined],
        ['codex', undefined],
      ],
    );
    assert.equal(next.sessionLimits.list()[0]!.intent.status, 'cancelled');
  });

  it('not when the card now tells its agent something else: a new job is told it, and the old one never goes on', async () => {
    for (const what of ['note', 'brief'] as const) {
      const s = setup();
      const jobId = await s.limited(s.approve(s.store));
      const next = s.open();
      next.recoverQueues();
      const batch = next.queues().current(1)!;
      assert.notEqual(jobBrief(batch), batchBrief(batch));
      const told = what === 'note' ? { note: 'Invented: leave a.txt alone.' } : { brief: jobBrief(batch) };
      const out = s.approve(next, 'claude', told)(A1, false) as { jobId: string };
      assert.notEqual(out.jobId, jobId, what);
      await s.settle(next);
      assert.deepEqual([s.ran.length, s.ran[1]!.resume], [2, undefined]);
      assert.ok(s.ran[1]!.prompt.includes(Object.values(told)[0]!), 'the new session is told it');
      assert.equal(next.sessionLimits.list()[0]!.intent.status, 'cancelled');
    }
  });

  it('is the owner’s once he asks for changes on it, or stops it: the queue tries no old session', async () => {
    for (const how of ['changes', 'stop'] as const) {
      const s = setup();
      const jobId = await s.limited(s.approve(s.store));
      const jobs = s.store.codingJobs!;
      if (how === 'changes') {
        const sortie = s.store.ledger.openSortie('owner', 'x', 'trusted');
        const { runId } = jobs.followUp({ jobId, prompt: 'invented change' }, sortie);
        await jobs.settled(runId);
      } else jobs.stop(jobId, jobId);
      assert.deepEqual(s.rows(), [[jobId, 'failed', 'cancelled']], how);
      const b = s.store.queues().current(1)!;
      assert.equal(
        s.store.queues().grants.limitedJob(1, b.batch, { step: A1, runner: 'claude', model: 'default' }),
        undefined,
      );
      assert.equal(s.store.sessionLimits.list()[0]!.intent.status, 'cancelled');
    }
  });

  it('when NERV died just after its queue took it back: it waits again, and nothing false is said a day later', async () => {
    const s = setup();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    // NERV ends between the queue's row and the start of the run.
    s.store.codingJobs!.resumeLimited = () => {
      throw Object.assign(new Error('invented end of the process'));
    };
    const { grants } = s.store.queues();
    grants.reopenLimited(jobId, grants.get(1, 1)!.round, null);
    assert.deepEqual(s.rows(), [[jobId, 'running', null]]);
    const next = s.open();
    next.recoverQueues();
    assert.deepEqual(s.rows(next), [[jobId, 'failed', 'session-resume']]);
    assert.deepEqual(s.approve(next)(A1), { state: 'running', jobId });
    await s.settle(next);
    assert.deepEqual(s.rows(next), [[jobId, 'ended', null]]);
    assert.equal(s.ran[1]!.resume, 'sess-q1x');
    await runSessionLimitTick(next.sessionLimits, next.resumeIntents, {
      owner: 'test',
      now: Date.now() + 48 * 3_600_000,
      jobs: next.codingJobs!,
      notify: (m) => assert.fail(m),
    });
  });

  it('a step that starts in a new job drops every earlier session of it, whatever its row says', async () => {
    const s = setup();
    const jobId = await s.limited(s.approve(s.store));
    // As a NERV without this fix left it.
    s.store.db.prepare("UPDATE queue_jobs SET state = 'interrupted', cause = NULL WHERE job_id = ?").run(jobId);
    const next = s.open();
    next.recoverQueues();
    const out = s.approve(next)(A1, false) as { jobId: string };
    assert.notEqual(out.jobId, jobId);
    await s.settle(next);
    const old = next.sessionLimits.list().find((r) => r.job?.jobId === jobId)!;
    assert.equal(old.intent.status, 'cancelled');
  });

  it('waits its turn when another job took the repository in the same moment', async () => {
    const s = setup();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    const row = s.store.queues().grants.jobs(1, 1)[0]!;
    const jobs = s.store.codingJobs!;
    const resume = jobs.resumeLimited.bind(jobs);
    const eva = new EvaJobs(s.store.db);
    // F-239-T02: a job of another record would run beside it.
    const other = `coding-${A1.slice(A1.indexOf(':') + 1).toLowerCase()}-0a1b2c3d`;
    jobs.resumeLimited = (id) => {
      eva.begin({ id: other, sortieId: 's-1', key: 'coding:alpha', hash: 'claude:' });
      return resume(id);
    };
    const held = start(A1);
    assert.equal(held.state === 'held' && held.wait?.cause, 'same-record');
    assert.deepEqual(s.store.queues().grants.jobs(1, 1)[0], row, 'the row is as before');
    eva.finish(other, 'completed');
    jobs.resumeLimited = resume;
    assert.deepEqual(start(A1), { state: 'running', jobId });
    await s.settle(s.store);
  });

  it('not when its work was changed: the queue is Stuck and says so, and starts nothing over it', async () => {
    const s = setup();
    const start = s.approve(s.store);
    const jobId = await s.limited(start);
    writeFileSync(join(s.ran[0]!.worktree, 'by-hand.txt'), 'x\n');
    start(A1);
    await s.settle(s.store);
    assert.deepEqual(s.rows(), [[jobId, 'failed', 'not-resumed']]);
    assert.equal(s.ran.length, 1);
    assert.equal(afterRunFailure({ cause: 'not-resumed', resetAt: null }, 1, '', Date.now()).do, 'stuck');
  });
});
