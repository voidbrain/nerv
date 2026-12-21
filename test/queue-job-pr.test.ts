import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { riverPast } from '../src/batch-river.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();

const repoWithRemote = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-queue-job-pr-'));
  dirs.push(root);
  const remotePath = join(root, 'remote.git');
  const repoPath = join(root, 'sample');
  git('init', '--bare', remotePath);
  git('init', '-b', 'main', repoPath);
  git('-C', repoPath, 'config', 'user.email', 'test@example.invalid');
  git('-C', repoPath, 'config', 'user.name', 'Test');
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
  git('-C', repoPath, 'add', '.');
  git('-C', repoPath, 'commit', '-m', 'init');
  git('-C', repoPath, 'remote', 'add', 'origin', remotePath);
  git('-C', repoPath, 'push', '-u', 'origin', 'main');
  return { root, repoPath };
};

// B-511-T01: a queue job marks its step done before its PR exists; NERV opens the PR later from the owner's
// coding.push_pr card. That PR is written back to the job's step, so the River's past finds the train that carried it.
describe('B-511-T01 a queue job PR opened after approval names its step', () => {
  it('the step of the job whose branch the PR opens gets its number, and its past batch sits under that train', async () => {
    const { root, repoPath } = repoWithRemote();
    const jobId = 'b-900-t01-0123abcd';
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value to 2' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n', 'utf8');
        git('-C', worktreePath, 'commit', '-qam', 'bump value');
        return { testPassed: true, testSummary: '1/1 passed', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(job.branch, `coding/${jobId}`);

    const store = new Store(join(root, 'nerv.db'));
    const q = store.queues();
    const now = new Date();
    q.freeze(1, ['sample:B-900-T01', 'sample:B-900-T02'], now);
    const claim = q.grants.claimJob({
      queue: 1,
      batch: 1,
      step: 'sample:B-900-T01',
      runner: 'r',
      model: 'm',
      round: 1,
    });
    q.grants.setJobId(claim, jobId);
    // The job's agent marks its step done with no PR; another step already names its own PR, which stays.
    q.progress(1, 'sample:B-900-T01', { state: 'done', note: 'PR opened by NERV after approval' }, now);
    q.progress(1, 'sample:B-900-T02', { state: 'done', pr: 70 }, now);
    q.sweep(1, 'done', 'sweep PRs sample#69', now);
    q.report(
      1,
      'Landed: sample:B-900-T02 #70\nFailed: none\nWaiting on the owner: none\nNext batch: sample:B-900-T03',
      now,
    );
    q.freeze(1, ['sample:B-900-T03'], now);

    store.codingPrOpener = () => 'https://example.invalid/org/sample/pull/71';
    const sortie = store.ledger.openSortie('owner', 'Push coding job', 'trusted');
    const proposal = store.runAction(sortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'B-900-T01: coding job',
        diffSummary: job.diffSummary,
        head: git('-C', job.worktreePath, 'rev-parse', 'HEAD'),
      },
    });
    assert.equal(store.decide(proposal.approvalId!, 'approve', 'owner').decision, 'approve');

    const past = q.past(new Date(Date.now() + 60_000));
    assert.deepEqual(
      past.flatMap((b) => b.steps.map((s) => [s.step, s.pr])),
      [
        ['sample:B-900-T01', 71],
        ['sample:B-900-T02', 70],
      ],
    );
    const trains = [
      { repo: 'sample', number: 80, members: [71], landed: true },
      { repo: 'sample', number: 81, members: [72], landed: true },
    ];
    assert.deepEqual(
      riverPast(past, trains, 4).map((b) => [b.id, b.train]),
      [['q1-p1', 'sample#80']],
    );
    store.close();
  });
});
