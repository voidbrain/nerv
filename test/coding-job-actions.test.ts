import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { openPr } from './fixtures/open-pr.mjs';
import { settledOutcome, Store } from '../src/store.ts';

// F-090-T12: a job's actions, each the owner's approval card: stop, ask for changes (a follow-up run on the same
// worktree and branch), and approve the job's PR (gh pr review --approve). Merging stays merge-when-green, no tool.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-actions-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const runs: { worktree: string; prompt: string }[] = [];
  const gates: (() => void)[] = [];
  const gh: string[][] = [];
  const service = () =>
    new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async (worktree, prompt, signal) => {
        runs.push({ worktree, prompt });
        await new Promise<void>((done) => {
          gates.push(done);
          signal.addEventListener('abort', () => done(), { once: true });
        });
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
      gh: (args) => {
        gh.push(args);
        return openPr(args, store.codingJobs!.list()[0]!.jobId);
      },
    });
  store.codingJobs = service();
  const sortie = store.ledger.openSortie('owner', 'job actions', 'trusted');
  const card = (tool: string, args: Record<string, unknown>) => {
    const proposed = store.runAction(sortie, { tool, stage: 'production', args });
    assert.equal(proposed.outcome, 'approval', `${tool} waits for the owner's card`);
    return store.decide(proposed.approvalId!, 'approve', 'owner');
  };
  // B-436-T02: a job reaches its agent after its git calls, asynchronous child processes.
  const started = async (n: number) => {
    for (const end = Date.now() + 10_000; runs.length < n && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 20));
  };
  return { root, repo, store, sortie, runs, gates, gh, card, started, service };
}

describe('F-090-T12 job actions are approval cards', () => {
  it('stop cancels a running job, behind the owner card', async () => {
    const { store, sortie, runs, card, started } = setup();
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
    await started(1);
    assert.equal(runs.length, 1);
    await card('coding.stop_job', { jobId }).result;
    const done = await store.codingJobs!.settled(jobId);
    assert.equal(done?.status, 'cancelled');
    assert.equal(store.codingJobs!.list()[0]!.state, 'cancelled');
  });

  it('B-607: a second Stop of the same run answers with the card that waits', async () => {
    const { store } = setup();
    const stop = (args: Record<string, unknown>) =>
      store.runAction(store.ledger.openSortie('owner', 'stop', 'trusted'), {
        tool: 'coding.stop_job',
        stage: 'production',
        args,
      });
    const waiting = async () => (await store.approvals(20)).length;
    const first = stop({ jobId: 'job-1', runId: 'run-1' });
    const second = stop({ runId: 'run-1', jobId: 'job-1' });
    assert.equal(second.outcome, 'approval');
    assert.equal(second.approvalId, first.approvalId);
    assert.equal(second.sortieId, first.sortieId, 'the errand to follow is the one that waits');
    assert.equal(await waiting(), 1);
    const open = store.db.prepare("SELECT count(*) AS n FROM sorties WHERE status='open' AND title='stop'").get() as {
      n: number;
    };
    assert.equal(open.n, 1, 'the second errand is closed');

    stop({ jobId: 'job-2', runId: 'run-2' });
    stop({ jobId: 'job-1', runId: 'run-3' });
    assert.equal(await waiting(), 3, 'another job and a later run have their own cards');
    store.decide(first.approvalId!, 'reject', 'owner');
    assert.notEqual(stop({ jobId: 'job-1', runId: 'run-1' }).approvalId, first.approvalId, 'a new card after a no');
  });

  it(
    'B-436-T02: a stop while git fetch runs starts no agent, and the job ends cancelled',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repo, store, sortie, runs, card } = setup();
      execFileSync('git', ['clone', '-q', '--bare', repo, join(root, 'origin.git')]);
      execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', join(root, 'origin.git')]);
      // A git that marks a fetch's start and then waits, so the stop comes while the fetch runs.
      const bin = join(root, 'bin');
      mkdirSync(bin);
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const fetching = join(root, 'fetching');
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh\ncase " $* " in *" fetch "*) : > '${fetching}'; sleep 1;; esac\nexec '${realGit}' "$@"\n`,
      );
      chmodSync(join(bin, 'git'), 0o755);
      const saved = process.env.PATH;
      process.env.PATH = `${bin}:${saved ?? ''}`;
      try {
        const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
        for (const end = Date.now() + 10_000; !existsSync(fetching) && Date.now() < end;)
          await new Promise((r) => setTimeout(r, 20));
        assert.ok(existsSync(fetching), 'the fetch started');
        await card('coding.stop_job', { jobId }).result;
        const done = await store.codingJobs!.settled(jobId);
        assert.equal(runs.length, 0, 'no agent started');
        assert.equal(done?.status, 'cancelled');
        assert.equal(store.codingJobs!.list()[0]!.state, 'cancelled');
      } finally {
        process.env.PATH = saved;
      }
    },
  );

  it('ask for changes runs again in the same worktree and branch with the owner prompt', async () => {
    const { store, sortie, runs, gates, card, started } = setup();
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
    await started(1);
    gates.shift()!();
    await store.codingJobs!.settled(jobId);
    const follow = (await card('coding.followup_job', { jobId, prompt: 'rename the helper' }).result) as {
      runId: string;
      jobId: string;
    };
    assert.equal(follow.jobId, jobId);
    await started(2);
    assert.equal(runs.length, 2);
    assert.equal(runs[1]!.worktree, runs[0]!.worktree, 'the same worktree, so the same branch');
    assert.equal(runs[1]!.prompt, 'rename the helper');
    gates.shift()!();
    await store.codingJobs!.settled(follow.runId);
    assert.throws(() => store.codingJobs!.followUp({ jobId: 'job-unknown1', prompt: 'x' }, sortie), /not known/);
  });

  it('F-216-T11: changes can be asked of a job from before a restart, in its folder; not without it, nor once merged', async () => {
    const { repo, store, sortie, runs, gates, started, service } = setup();
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
    await started(1);
    gates.shift()!();
    await store.codingJobs!.settled(jobId);
    store.codingJobs = service();
    const { runId } = store.codingJobs.followUp({ jobId, prompt: 'rename the helper' }, sortie);
    await started(2);
    assert.deepEqual(runs[1], { worktree: runs[0]!.worktree, prompt: 'rename the helper' });
    gates.shift()!();
    await store.codingJobs.settled(runId);

    const url = 'https://github.com/example/sample/pull/7';
    store.db.prepare('UPDATE coding_runs SET pr = 7, pr_url = ? WHERE job_id = ?').run(url, jobId);
    store.watchPr(url);
    const pr = { mergeable: 'UNKNOWN', reviewDecision: '', statusCheckRollup: [] };
    store.prThreads.record('example/sample#7', { ...pr, state: 'MERGED' });
    const ask = () => store.codingJobs!.followUp({ jobId, prompt: 'more' }, sortie);
    assert.throws(ask, /is merged; start a new job/);
    store.db.prepare('UPDATE coding_runs SET pr = NULL, pr_url = NULL').run();
    execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', runs[0]!.worktree]);
    assert.throws(ask, /has no folder any more; start a new job/);
    assert.equal(store.codingJobs.list()[0]!.noFolder, true, 'so nothing offers it');
  });

  it('F-191-T12: a PR that did not land makes one waiting card for its job, and none that approving could not run', async () => {
    const { store, sortie, runs, gates, started } = setup();
    const propose = (id: string) => store.proposeFollowupCard(id, 'fix the failed check');
    assert.throws(() => propose('job-unknown1'), /not known/);
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
    await started(1);
    assert.throws(() => propose(jobId), /still running/);
    gates.shift()!();
    await store.codingJobs!.settled(jobId);
    assert.deepEqual(await store.approvals(20), [], 'no card for either');
    assert.equal(propose(jobId), true);
    assert.equal(propose(jobId), true);
    const cards = await store.approvals(20);
    assert.equal(cards.length, 1, 'the card that waits is the answer to the second');
    assert.equal(runs.length, 1, 'nothing runs before the owner approves');
    await store.decide(cards[0]!.id, 'approve', 'owner').result;
    await started(2);
    assert.equal(runs[1]!.prompt, 'fix the failed check');
    gates.shift()!();
  });

  it('approve approves the job PR with gh and never merges', async () => {
    const { store, sortie, gates, gh, card, started } = setup();
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'first' }, sortie);
    await started(1);
    gates.shift()!();
    await store.codingJobs!.settled(jobId);
    assert.equal(
      (await settledOutcome(card('coding.approve_pr', { jobId, repo: 'sample', pr: 7, head: 'c'.repeat(40) }))).error,
      undefined,
    );
    assert.deepEqual(
      gh.filter((args) => args[1] !== 'view'),
      [
        [
          ...['api', '-X', 'POST', 'repos/voidbrain/sample/pulls/7/reviews'],
          ...['-f', `commit_id=${'c'.repeat(40)}`, '-f', 'event=APPROVE'],
        ],
      ],
    );
    assert.ok(!gh.flat().includes('merge'), 'no tool merges');
  });
});
