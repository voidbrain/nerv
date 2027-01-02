import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, it, mock } from 'node:test';
import { CodingAgentError } from '../src/coding-agent-error.ts';
import {
  buildHarnessPushProposal,
  defaultPrOpener,
  detachJobHeadAsync,
  jobBranchCommits,
  jobRepoPath,
  jobWorkState,
  nameOpenedPrAsync,
  pushBranchAndOpenPr,
  repositoryGitEnv,
  runCodingJobInWorktree,
  runHarnessJobInWorktree,
  transientPushError,
  type AllowedCodingRepo,
  type CodingJobAgentRunner,
} from '../src/coding-job.ts';
import { Store } from '../src/store.ts';
import { jobGitEnv } from '../src/job-commands.ts';

const dirs: string[] = [];
const makeRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-job-'));
  dirs.push(root);
  const repoPath = join(root, 'sample-repo');
  execFileSync('git', ['init', '-b', 'main', repoPath], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'config', 'user.email', 'test@example.invalid'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'config', 'user.name', 'Test'], { stdio: 'pipe' });
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
  execFileSync('git', ['-C', repoPath, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'commit', '-m', 'init'], { stdio: 'pipe' });
  return repoPath;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('F-084-T02 run coding change in a fresh worktree', () => {
  it('runs in a fresh worktree leaving primary checkout untouched and reports diff, tests, and spend', async () => {
    const repoPath = makeRepo();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];

    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'j1', prompt: 'Bump value to 2' },
      allowlist,
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n', 'utf8');
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1200, costUsd: 0.04 };
      },
    );

    assert.equal(result.status, 'completed');
    assert.notEqual(result.worktreePath, repoPath);
    assert.equal(existsSync(result.worktreePath), true);
    assert.equal(readFileSync(join(repoPath, 'index.ts'), 'utf8'), 'export const value = 1;\n');
    assert.equal(readFileSync(join(result.worktreePath, 'index.ts'), 'utf8'), 'export const value = 2;\n');
    assert.match(result.diffSummary, /index\.ts/);
    assert.equal(result.testResult.passed, true);
    assert.equal(result.spend.tokens, 1200);
    assert.equal(result.spend.costUsd, 0.04);
  });

  it('cancels the agent and preserves the worktree for inspection', async () => {
    const repoPath = makeRepo();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const abort = new AbortController();

    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'j2', prompt: 'Long task' },
      allowlist,
      async (worktreePath, _prompt, signal) => {
        writeFileSync(join(worktreePath, 'wip.txt'), 'partial', 'utf8');
        abort.abort();
        assert.equal(signal.aborted, true);
        return { testPassed: false, testSummary: 'interrupted', tokens: 300, costUsd: 0.01 };
      },
      { signal: abort.signal },
    );

    assert.equal(result.status, 'cancelled');
    assert.equal(existsSync(result.worktreePath), true);
    assert.equal(existsSync(join(result.worktreePath, 'wip.txt')), true);
  });

  it('B-436-T02: a Stop while the worktree is made starts no agent and keeps the worktree', async () => {
    const repoPath = makeRepo();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const abort = new AbortController();
    let ran = false;

    const job = runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'j2b', prompt: 'Long task' },
      allowlist,
      async () => {
        ran = true;
        return { testPassed: true, testSummary: 'ran', tokens: 0, costUsd: 0 };
      },
      { signal: abort.signal },
    );
    abort.abort();
    const result = await job;

    assert.equal(ran, false, 'no agent started');
    assert.equal(result.status, 'cancelled');
    assert.equal(existsSync(result.worktreePath), true);
  });

  it('rejects repositories outside the allowlist', async () => {
    await assert.rejects(
      () =>
        runCodingJobInWorktree({ repoId: 'unknown', jobId: 'j3', prompt: 'x' }, [], async () => ({
          testPassed: true,
          testSummary: 'ok',
          tokens: 0,
          costUsd: 0,
        })),
      /not in the owner-approved coding allowlist/,
    );
  });
});

/** F-191-T19: the commit a coding.push_pr card approves. */
const headOf = (worktreePath: string) =>
  execFileSync('git', ['-C', worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
/** The commit a job's branch points at, read from the repository's own Git folder (B-376), as an approved card names it. */
const branchTip = (worktreePath: string, branch: string) =>
  execFileSync('git', ['--git-dir', join(jobRepoPath(worktreePath), '.git'), 'rev-parse', `refs/heads/${branch}`], {
    encoding: 'utf8',
  }).trim();

const makeRepoWithBareRemote = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-push-'));
  dirs.push(root);
  const remotePath = join(root, 'remote.git');
  execFileSync('git', ['init', '--bare', remotePath], { stdio: 'pipe' });
  const repoPath = join(root, 'sample-repo');
  execFileSync('git', ['init', '-b', 'main', repoPath], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'config', 'user.email', 'test@example.invalid'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'config', 'user.name', 'Test'], { stdio: 'pipe' });
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
  execFileSync('git', ['-C', repoPath, 'add', '.'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'commit', '-m', 'init'], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', remotePath], { stdio: 'pipe' });
  execFileSync('git', ['-C', repoPath, 'push', '-u', 'origin', 'main'], { stdio: 'pipe' });
  return { root, repoPath, remotePath };
};

describe('B-374: a job starts from the remote default branch, not a stale local one', () => {
  it('fetches origin and starts the worktree from origin/main when the local main is behind', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    // Another clone moves origin/main ahead; the configured checkout's local main is never pulled.
    const other = join(root, 'other');
    execFileSync('git', ['clone', '-q', '-b', 'main', remotePath, other], { stdio: 'pipe' });
    execFileSync('git', ['-C', other, 'config', 'user.email', 'test@example.invalid'], { stdio: 'pipe' });
    execFileSync('git', ['-C', other, 'config', 'user.name', 'Test'], { stdio: 'pipe' });
    writeFileSync(join(other, 'index.ts'), 'export const value = 9;\n', 'utf8');
    execFileSync('git', ['-C', other, 'commit', '-qam', 'ahead'], { stdio: 'pipe' });
    execFileSync('git', ['-C', other, 'push', '-q', 'origin', 'main'], { stdio: 'pipe' });
    const remoteHead = execFileSync('git', ['-C', other, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const localHead = execFileSync('git', ['-C', repoPath, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    assert.notEqual(localHead, remoteHead);

    let seen = '';
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'stale', prompt: 'x' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        seen = execFileSync('git', ['-C', worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(result.status, 'completed');
    assert.equal(seen, remoteHead);
    assert.equal(execFileSync('git', ['-C', repoPath, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), localHead);
  });
});

describe('F-084-T03 push and open the PR behind approval', () => {
  it('shows an Orange approval card with diff summary and never pushes on expiry or rejection', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'j4', prompt: 'Bump value to 2' },
      allowlist,
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 100, costUsd: 0.01 };
      },
    );

    const store = new Store(join(root, 'nerv.db'));
    let openerCalled = 0;
    store.codingPrOpener = () => {
      openerCalled += 1;
      return 'https://example.invalid/org/repo/pull/42';
    };

    const expiredSortie = store.ledger.openSortie('owner', 'Push coding job j4 (expired)', 'trusted');
    const expiredProposal = store.runAction(
      expiredSortie,
      {
        tool: 'coding.push_pr',
        stage: 'production',
        args: {
          worktreePath: job.worktreePath,
          branch: job.branch,
          baseBranch: 'main',
          title: 'Bump value to 2',
          diffSummary: job.diffSummary,
          // F-191-T19: the card names the commit its diff describes; only that commit is pushed.
          head: headOf(job.worktreePath),
        },
      },
      undefined,
    );
    assert.equal(expiredProposal.outcome, 'approval');
    assert.equal(expiredProposal.pattern, 'orange');
    assert.ok(expiredProposal.approvalId);
    // Force expiry on the approval row to verify expired approvals never push.
    store.db
      .prepare('UPDATE approvals SET expires=? WHERE id=?')
      .run(new Date(Date.now() - 1000).toISOString(), expiredProposal.approvalId);
    const expiredDecided = store.decide(expiredProposal.approvalId!, 'approve', 'owner');
    assert.equal(expiredDecided.decision, 'expired');
    assert.equal(expiredDecided.result, undefined);
    assert.equal(openerCalled, 0);
    assert.equal(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
      '',
    );

    const rejectedSortie = store.ledger.openSortie('owner', 'Push coding job j4 (rejected)', 'trusted');
    const rejectedProposal = store.runAction(rejectedSortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Bump value to 2',
        diffSummary: job.diffSummary,
        // F-191-T19: the card names the commit its diff describes; only that commit is pushed.
        head: headOf(job.worktreePath),
      },
    });
    assert.equal(rejectedProposal.outcome, 'approval');
    assert.equal(rejectedProposal.pattern, 'orange');
    const [pendingCard] = store.ledger.pendingApprovals();
    assert.equal(pendingCard?.card.pattern, 'orange');
    assert.equal(pendingCard?.card.args.diffSummary, job.diffSummary);

    const rejected = store.decide(rejectedProposal.approvalId!, 'reject', 'owner');
    assert.equal(rejected.decision, 'reject');
    assert.equal(openerCalled, 0);
    assert.equal(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
      '',
    );
    store.close();
  });

  it('pushes the branch, opens the PR, and returns the PR link only after approval', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'j5', prompt: 'Bump value to 3' },
      allowlist,
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 3;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value to 3'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 120, costUsd: 0.02 };
      },
    );

    const store = new Store(join(root, 'nerv.db'));
    store.codingPrOpener = ({ branch, baseBranch, title }) => {
      assert.equal(branch, job.branch);
      assert.equal(baseBranch, 'main');
      assert.equal(title, 'Bump value to 3');
      return 'https://example.invalid/org/repo/pull/99';
    };

    const sortie = store.ledger.openSortie('owner', 'Push coding job j5', 'trusted');
    const proposal = store.runAction(sortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Bump value to 3',
        body: 'Automated coding job result.',
        diffSummary: job.diffSummary,
        // F-191-T19: the card names the commit its diff describes; only that commit is pushed.
        head: headOf(job.worktreePath),
      },
    });
    assert.equal(proposal.outcome, 'approval');
    assert.equal(proposal.pattern, 'orange');
    assert.equal(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
      '',
    );

    const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
    assert.equal(decided.decision, 'approve');
    // F-191-T19: the result names the head it pushed, so automatic landing (F-191-T11) lands only that head.
    const head = execFileSync('git', ['-C', job.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.deepEqual(decided.result, {
      branch: job.branch,
      remote: 'origin',
      prUrl: 'https://example.invalid/org/repo/pull/99',
      head,
    });
    assert.match(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }),
      new RegExp(`^${head}\\trefs/heads/${job.branch}`),
    );
    // F-191-T19: the Ledger keeps the pushed head with the approved action.
    const done = store.db
      .prepare(
        "SELECT e.payload AS payload FROM events e JOIN actions x ON x.id=e.action_id WHERE e.kind='action.done' AND x.tool='coding.push_pr'",
      )
      .all() as { payload: string }[];
    assert.equal(done.length, 1);
    assert.equal((JSON.parse(done[0]!.payload) as { result: { head: string } }).result.head, head);
    store.close();
  });
});

describe('F-191-T19 an approved push is bound to the commit on its card', () => {
  const committed = async (repoPath: string, jobId: string) =>
    runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 6;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
  const propose = (store: Store, job: { worktreePath: string; branch: string; diffSummary: string }, head?: string) =>
    store.runAction(store.ledger.openSortie('owner', 'Push coding job', 'trusted'), {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Bump value',
        diffSummary: job.diffSummary,
        ...(head === undefined ? {} : { head }),
      },
    });

  it('a branch that moved after the card pushes nothing and says so', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const job = await committed(repoPath, 't19a');
    const store = new Store(join(root, 'nerv.db'));
    let opened = 0;
    store.codingPrOpener = () => {
      opened += 1;
      return 'https://example.invalid/org/repo/pull/7';
    };
    try {
      const approved = headOf(job.worktreePath);
      const proposal = propose(store, job, approved);
      // A follow-up run commits B on the same branch before the owner approves the card for A.
      writeFileSync(join(job.worktreePath, 'index.ts'), 'export const value = 7;\n', 'utf8');
      execFileSync('git', ['-C', job.worktreePath, 'commit', '-qam', 'follow-up'], { stdio: 'pipe' });
      // B-392: a job commits on a detached HEAD; NERV moves the branch when it adopts the run's commits.
      execFileSync('git', ['-C', repoPath, 'update-ref', `refs/heads/${job.branch}`, headOf(job.worktreePath)]);
      assert.notEqual(branchTip(job.worktreePath, job.branch), approved);
      const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
      assert.equal(decided.result, undefined);
      assert.match(String(decided.error), /moved past the approved commit/);
      assert.equal(opened, 0, 'no PR opened');
      assert.equal(
        execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
        '',
        'neither B nor A is pushed',
      );
    } finally {
      store.close();
    }
  });

  it('a card with no head, or one that is not a commit SHA, pushes nothing', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const job = await committed(repoPath, 't19b');
    const store = new Store(join(root, 'nerv.db'));
    store.codingPrOpener = () => 'https://example.invalid/org/repo/pull/8';
    try {
      for (const head of [undefined, 'main', 'abc123']) {
        const decided = store.decide(propose(store, job, head).approvalId!, 'approve', 'owner');
        assert.equal(decided.result, undefined);
        // B-412-T04 (requirement changed): a card with no head says it predates commit binding.
        assert.match(String(decided.error), /head|commit binding/);
      }
      assert.equal(
        execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
        '',
      );
    } finally {
      store.close();
    }
  });
});

describe('B-192 a repository hook that runs node works from a service PATH without node', () => {
  // The launchd service's PATH had no node; the harness push guard (a pre-push hook) ran `node` and the push failed.
  const pathWithoutNode = (root: string) => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    symlinkSync(git, join(bin, 'git'));
    return bin;
  };
  const withPath = <T>(path: string, run: () => T): T => {
    const saved = process.env.PATH;
    process.env.PATH = path;
    try {
      return run();
    } finally {
      process.env.PATH = saved;
    }
  };
  const committedJob = async (repoPath: string, jobId: string) =>
    runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 4;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
  const hook = (repoPath: string, body: string) => {
    const file = join(repoPath, '.git', 'hooks', 'pre-push');
    writeFileSync(file, `#!/bin/sh\n${body}\n`, 'utf8');
    chmodSync(file, 0o755);
  };
  const approvePush = (root: string, job: { worktreePath: string; branch: string; diffSummary: string }) => {
    const store = new Store(join(root, 'nerv.db'));
    store.codingPrOpener = () => 'https://example.invalid/org/repo/pull/5';
    const sortie = store.ledger.openSortie('owner', 'Push coding job', 'trusted');
    const proposal = store.runAction(sortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Bump value',
        diffSummary: job.diffSummary,
        // F-191-T19: the card names the commit its diff describes; only that commit is pushed.
        head: headOf(job.worktreePath),
      },
    });
    try {
      return store.decide(proposal.approvalId!, 'approve', 'owner');
    } finally {
      store.close();
    }
  };

  it(
    'pushes through a pre-push hook that calls node when the PATH has no node',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath, remotePath } = makeRepoWithBareRemote();
      const job = await committedJob(repoPath, 'b192a');
      hook(repoPath, 'exec node -e "process.exit(0)"');
      const decided = withPath(pathWithoutNode(root), () => approvePush(root, job));
      assert.equal(decided.error, undefined);
      assert.equal(
        (decided.result as { prUrl?: string } | undefined)?.prUrl,
        'https://example.invalid/org/repo/pull/5',
      );
      assert.match(
        execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }),
        new RegExp(`refs/heads/${job.branch}`),
      );
    },
  );

  it('shows a hook refusal as the reason the push failed', { skip: process.platform === 'win32' }, async () => {
    const { root, repoPath } = makeRepoWithBareRemote();
    const job = await committedJob(repoPath, 'b192b');
    hook(repoPath, 'echo "push refused: example guard rule" >&2; exit 1');
    const decided = withPath(pathWithoutNode(root), () => approvePush(root, job));
    assert.match(String(decided.error), /push refused: example guard rule/);
  });
});

describe('B-196 gh is found from a service PATH without Homebrew, and a missing gh says so plainly', () => {
  // The launchd service's PATH lacked /opt/homebrew/bin: an approved reorder failed with "spawnSync gh ENOENT".
  const setup = async (jobId: string) => {
    const { root, repoPath } = makeRepoWithBareRemote();
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 5;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
    const bin = join(root, 'bin');
    mkdirSync(bin);
    symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
    const tools = join(root, 'homebrew-bin');
    mkdirSync(tools);
    return { job, bin, tools };
  };
  const request = (job: { worktreePath: string; branch: string }) => ({
    worktreePath: job.worktreePath,
    branch: job.branch,
    baseBranch: 'main',
    title: 'Bump value',
    // F-191-T19: every push names the approved commit (requirement changed).
    head: headOf(job.worktreePath),
  });
  const withPath = <T>(path: string, run: () => T): T => {
    const saved = process.env.PATH;
    process.env.PATH = path;
    try {
      return run();
    } finally {
      process.env.PATH = saved;
    }
  };

  it('finds gh in a known tool folder the PATH does not list', { skip: process.platform === 'win32' }, async () => {
    const { job, bin, tools } = await setup('b196a');
    const gh = join(tools, 'gh');
    writeFileSync(gh, '#!/bin/sh\necho https://example.invalid/org/repo/pull/6\n', 'utf8');
    chmodSync(gh, 0o755);
    const pushed = withPath(bin, () => pushBranchAndOpenPr(request(job), (o) => defaultPrOpener(o, [tools])));
    assert.equal(pushed.prUrl, 'https://example.invalid/org/repo/pull/6');
  });

  it('a missing gh is a plain setup message, not ENOENT', { skip: process.platform === 'win32' }, async () => {
    const { job, bin, tools } = await setup('b196b');
    assert.throws(
      () => withPath(bin, () => pushBranchAndOpenPr(request(job), (o) => defaultPrOpener(o, [tools]))),
      (e: Error) => /GitHub CLI/.test(e.message) && !/ENOENT/.test(e.message),
    );
  });

  // B-436-T02 review: a push or a PR open that never ends holds the nervous loop; each has a time limit.
  it(
    'a git push that hangs ends at its time limit with a clear error',
    { skip: process.platform === 'win32' },
    async () => {
      const { job, bin, tools } = await setup('b436push');
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      rmSync(join(bin, 'git'));
      writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = push ] && exec /bin/sleep 30\nexec '${realGit}' "$@"\n`);
      chmodSync(join(bin, 'git'), 0o755);
      const t0 = Date.now();
      assert.throws(
        () => withPath(bin, () => pushBranchAndOpenPr(request(job), (o) => defaultPrOpener(o, [tools]), 500)),
        /git push did not finish within 0\.5 s/,
      );
      assert.ok(Date.now() - t0 < 10_000, 'the push stopped at its limit');
    },
  );

  it(
    'a gh pr create that hangs ends at its time limit with a clear error',
    { skip: process.platform === 'win32' },
    async () => {
      const { job, bin, tools } = await setup('b436gh');
      writeFileSync(join(tools, 'gh'), '#!/bin/sh\nexec /bin/sleep 30\n');
      chmodSync(join(tools, 'gh'), 0o755);
      const t0 = Date.now();
      assert.throws(
        () => withPath(bin, () => pushBranchAndOpenPr(request(job), (o) => defaultPrOpener(o, [tools], 500))),
        /gh pr create did not finish within 0\.5 s/,
      );
      assert.ok(Date.now() - t0 < 10_000, 'gh stopped at its limit');
    },
  );
});

// B-312-T01: three reorder branches stayed on the coordinator with no PR: the job pushed, the opener failed, and only
// the local branch was removed. When the PR is not opened, the pushed branch is deleted from the remote too.
describe('B-312 a branch pushed for a PR that is not opened is deleted from the remote', () => {
  const setup = async (jobId: string) => {
    const { repoPath, remotePath } = makeRepoWithBareRemote();
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 7;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
    const onRemote = () =>
      execFileSync('git', ['-C', remotePath, 'branch', '--list', job.branch], { encoding: 'utf8' }).trim() !== '';
    const request = {
      worktreePath: job.worktreePath,
      branch: job.branch,
      baseBranch: 'main',
      title: 'Bump value',
      head: headOf(job.worktreePath),
    };
    return { onRemote, request };
  };

  it('an opener that throws: the error reaches the caller and the branch is gone from the remote', async () => {
    const { onRemote, request } = await setup('b312a');
    assert.throws(
      () =>
        pushBranchAndOpenPr(request, () => {
          throw new Error('invented opener failure');
        }),
      /invented opener failure/,
    );
    assert.equal(onRemote(), false);
  });

  it('an opener that returns no URL: refused, and the branch is gone from the remote', async () => {
    const { onRemote, request } = await setup('b312b');
    assert.throws(() => pushBranchAndOpenPr(request, () => ''), /did not return a pull request URL/);
    assert.equal(onRemote(), false);
  });

  it('an opened PR keeps its branch', async () => {
    const { onRemote, request } = await setup('b312c');
    assert.equal(
      pushBranchAndOpenPr(request, () => 'https://example.invalid/pull/1').prUrl,
      'https://example.invalid/pull/1',
    );
    assert.equal(onRemote(), true);
  });
});

// B-389-T01: a Codex or OpenCode job is not sandboxed like a Claude one: it could plant a program in the repository's
// shared Git config that NERV's own git commands on its branch then run. NERV puts the config back before any of them.
describe('B-389 a job cannot leave a change in the shared Git config for NERV to run', () => {
  it(
    'a planted core.fsmonitor program does not run in NERV and the config is put back',
    { skip: process.platform === 'win32' },
    async () => {
      const repoPath = makeRepo();
      const marker = join(repoPath, '..', 'planted-ran');
      const script = join(repoPath, '..', 'planted.sh');
      writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`, 'utf8');
      chmodSync(script, 0o755);
      const config = join(repoPath, '.git', 'config');
      const before = readFileSync(config, 'utf8');
      const job = await runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'b389', prompt: 'Bump value' },
        [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        async (worktreePath) => {
          // As an unsandboxed agent can: the shared config, not the worktree's own.
          execFileSync('git', ['-C', worktreePath, 'config', 'core.fsmonitor', script], { stdio: 'pipe' });
          writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 8;\n', 'utf8');
          return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
        },
      );
      assert.equal(existsSync(marker), false, 'the planted program never ran in NERV');
      assert.equal(readFileSync(config, 'utf8'), before, 'the shared config is as it was before the job');
      assert.equal(job.testResult.passed, false, 'the job fails');
      assert.match(job.testResult.summary, /Git config/);
    },
  );

  // B-432-T01: another process using the repository writes branch tracking keys there; that is not the job's change.
  it('a concurrent branch tracking write neither fails the job nor is reverted', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b432', prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        // What `git worktree add -b x <path> origin/main` or `git push -u` in another session writes.
        execFileSync('git', ['-C', repoPath, 'config', 'branch.other.remote', 'origin'], { stdio: 'pipe' });
        execFileSync('git', ['-C', repoPath, 'config', 'branch.other.merge', 'refs/heads/other'], { stdio: 'pipe' });
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 9;\n', 'utf8');
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
    assert.equal(job.status, 'completed');
    assert.equal(job.testResult.passed, true);
    assert.match(
      readFileSync(config, 'utf8'),
      /\[branch "other"\][^[]*remote = origin/,
      'the other process keeps its entry',
    );
  });

  it('a planted key next to a concurrent branch write still fails the job and is put back', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b432b', prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async () => {
        execFileSync('git', ['-C', repoPath, 'config', 'branch.other.remote', 'origin'], { stdio: 'pipe' });
        execFileSync('git', ['-C', repoPath, 'config', 'core.fsmonitor', '/nowhere/planted'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(job.status, 'failed');
    assert.match(job.testResult.summary, /shared Git config/);
    assert.doesNotMatch(readFileSync(config, 'utf8'), /fsmonitor/);
  });

  // B-432-T02: a job's own write of where its branch pushes or pulls would steer a later plain git push or git pull.
  it('a job setting branch.<its branch>.pushRemote to a local path fails and the key is put back', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b432d', prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async () => {
        execFileSync('git', ['-C', repoPath, 'config', 'branch.coding/b432d.pushRemote', '/nowhere/elsewhere'], {
          stdio: 'pipe',
        });
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(job.status, 'failed');
    assert.match(job.testResult.summary, /shared Git config/);
    assert.doesNotMatch(readFileSync(config, 'utf8'), /elsewhere/);
  });

  it('a job setting pushRemote on another branch, or remote/merge on its own branch, fails and is put back', async () => {
    for (const [id, key] of [
      ['b432e', 'branch.other.pushRemote'],
      ['b432f', 'branch.coding/b432f.remote'],
      ['b432g', 'branch.coding/b432g.merge'],
    ] as const) {
      const repoPath = makeRepo();
      const config = join(repoPath, '.git', 'config');
      const job = await runCodingJobInWorktree(
        { repoId: 'sample', jobId: id, prompt: 'Bump value' },
        [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        async () => {
          execFileSync('git', ['-C', repoPath, 'config', key, '/nowhere/elsewhere'], { stdio: 'pipe' });
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        },
      );
      assert.equal(job.status, 'failed', key);
      assert.doesNotMatch(readFileSync(config, 'utf8'), /elsewhere/, key);
    }
  });

  // B-432-T01 review: git reads a second header on the same line, so this key is core.fsmonitor, not a branch key.
  it('a key planted after a branch header on the same line still fails the job and is put back', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b432c', prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async () => {
        writeFileSync(config, `${readFileSync(config, 'utf8')}[branch "y"][core]\n\tfsmonitor = /nowhere/planted\n`);
        assert.equal(
          execFileSync('git', ['config', '--file', config, '--get', 'core.fsmonitor'], { encoding: 'utf8' }).trim(),
          '/nowhere/planted',
        );
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(job.status, 'failed');
    assert.match(job.testResult.summary, /shared Git config/);
    assert.doesNotMatch(readFileSync(config, 'utf8'), /fsmonitor/);
  });
});

describe('F-091-T01 harness job template', () => {
  it('refuses untagged or branch template references before creating a worktree', async () => {
    const repoPath = makeRepo();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    for (const badTag of ['', 'main', 'HEAD', 'latest']) {
      await assert.rejects(
        () =>
          runHarnessJobInWorktree(
            { repoId: 'sample', jobId: 'h0', templateRepo: 'https://example.invalid/harness', templateTag: badTag },
            allowlist,
            async () => ({ testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 }),
          ),
        /pinned release tag/,
      );
    }
  });

  it('applies a pinned template tag following APPLY.md, runs checks, and opens a PR behind Orange approval', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];

    const job = await runHarnessJobInWorktree(
      {
        repoId: 'sample',
        jobId: 'h1',
        templateRepo: 'https://example.invalid/project-harness',
        templateTag: 'v10.1.0',
      },
      allowlist,
      async (worktreePath, prompt, context) => {
        assert.equal(context.templateTag, 'v10.1.0');
        assert.equal(context.applyProcedurePath, 'APPLY.md');
        assert.match(prompt, /v10\.1\.0/);
        assert.match(prompt, /APPLY\.md/);
        writeFileSync(join(worktreePath, '.harness.json'), '{"version":"10.1.0"}\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'apply harness v10.1.0'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: 'check:fast passed', tokens: 500, costUsd: 0.02 };
      },
    );

    assert.equal(job.status, 'completed');
    assert.equal(job.templateTag, 'v10.1.0');
    assert.equal(job.applyProcedurePath, 'APPLY.md');
    assert.equal(job.testResult.passed, true);

    const store = new Store(join(root, 'nerv.db'));
    store.codingPrOpener = ({ branch, title }) => {
      assert.equal(branch, job.branch);
      assert.match(title, /v10\.1\.0/);
      return 'https://example.invalid/org/repo/pull/101';
    };

    const sortie = store.ledger.openSortie('owner', 'Apply harness v10.1.0', 'trusted');
    const harnessProposal = buildHarnessPushProposal(job, { baseBranch: 'main' });
    // F-191-T19: the card names the commit the job left on its branch.
    assert.equal(harnessProposal.args.head, headOf(job.worktreePath));
    const proposal = store.runAction(sortie, harnessProposal);
    assert.equal(proposal.outcome, 'approval');
    assert.equal(proposal.pattern, 'orange');
    assert.equal(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
      '',
    );

    const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
    assert.equal(decided.decision, 'approve');
    assert.deepEqual(decided.result, {
      branch: job.branch,
      remote: 'origin',
      prUrl: 'https://example.invalid/org/repo/pull/101',
      // F-191-T19: the head it pushed (requirement changed: an approved push records its head).
      head: execFileSync('git', ['-C', job.worktreePath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    });
    store.close();
  });
});

describe('F-241-T01 a PR NERV opens keeps the review class its changed files call for', () => {
  const openPr = async (jobId: string, path: string, pr: number) => {
    const { root, repoPath } = makeRepoWithBareRemote();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const job = await runCodingJobInWorktree({ repoId: 'sample', jobId, prompt: 'Change' }, allowlist, async (wt) => {
      mkdirSync(join(wt, dirname(path)), { recursive: true });
      writeFileSync(join(wt, path), 'changed\n', 'utf8');
      execFileSync('git', ['-C', wt, 'add', '.'], { stdio: 'pipe' });
      execFileSync('git', ['-C', wt, 'commit', '-m', 'change'], { stdio: 'pipe' });
      return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
    });
    const store = new Store(join(root, 'nerv.db'));
    store.codingPrOpener = () => `https://github.com/example/sample/pull/${pr}`;
    const sortie = store.ledger.openSortie('owner', 'Push', 'trusted');
    const proposal = store.runAction(sortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: {
        worktreePath: job.worktreePath,
        branch: job.branch,
        baseBranch: 'main',
        title: 'Change',
        diffSummary: job.diffSummary,
        head: headOf(job.worktreePath),
      },
    });
    store.decide(proposal.approvalId!, 'approve', 'owner');
    const stored = store.prThreads.reviewClass(`example/sample#${pr}`);
    store.close();
    return stored;
  };

  it('stores none for a records-only PR and security for a lander change, set when the PR opens', async () => {
    assert.equal(await openPr('rc1', 'docs/work/note.md', 7), 'none'); // F-241-T06: only records need no reader
    assert.equal(await openPr('rc2', 'src/lander-extra.ts', 8), 'security');
  });
});

describe('F-128-T01 a coding job measures its instruction load and refuses a route that cannot hold it', () => {
  const withRules = () => {
    const repoPath = makeRepo();
    // 40,000 characters of rules (10,000 tokens at characters ÷ 4), 400 in CLAUDE.md, 4,000 in each procedure.
    writeFileSync(join(repoPath, 'AGENTS.md'), 'a'.repeat(40_000), 'utf8');
    writeFileSync(join(repoPath, 'CLAUDE.md'), 'c'.repeat(400), 'utf8');
    mkdirSync(join(repoPath, 'docs', 'agents'), { recursive: true });
    for (const name of ['session-start.md', 'pull-requests.md', 'verification.md'])
      writeFileSync(join(repoPath, 'docs', 'agents', name), 'p'.repeat(4_000), 'utf8');
    writeFileSync(join(repoPath, 'docs', 'agents', 'unrelated.md'), 'u'.repeat(400_000), 'utf8');
    return repoPath;
  };

  it('refuses a window below the load plus 16,384 tokens with the numbers, and nothing runs', async () => {
    const repoPath = withRules();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    let ran = false;
    // 10,000 + 100 + 3,000 instruction tokens, 2,000 task tokens: 15,100 + 16,384 = 31,484 fits 32,768 but not 31,000.
    await assert.rejects(
      runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'small', prompt: 't'.repeat(8_000) },
        allowlist,
        async () => {
          ran = true;
          return { testPassed: true, testSummary: '', tokens: 0, costUsd: 0 };
        },
        { route: { contextTokens: 31_000 } },
      ),
      /refused.*13,100 instruction tokens.*2,000 task tokens.*16,384.*31,000/,
    );
    assert.equal(ran, false, 'the agent never starts');
    assert.equal(existsSync(join(repoPath, '..', 'sample-repo.worktrees', 'job-small')), false, 'no worktree');
  });

  it('refuses any window below 32,768 tokens, even when the load would fit', async () => {
    const repoPath = makeRepo();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    await assert.rejects(
      runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'tiny', prompt: 'Bump' },
        allowlist,
        async () => ({ testPassed: true, testSummary: '', tokens: 0, costUsd: 0 }),
        { route: { contextTokens: 32_000 } },
      ),
      /refused.*32,000.*32,768/,
    );
  });

  it("admits a route that holds the load unchanged, and counts with the route's own counter when it has one", async () => {
    const repoPath = withRules();
    const allowlist: AllowedCodingRepo[] = [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }];
    const counted: number[] = [];
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'fits', prompt: 't'.repeat(8_000) },
      allowlist,
      async (_worktree, prompt) => {
        assert.equal(prompt, 't'.repeat(8_000), 'the prompt is passed unchanged');
        return { testPassed: true, testSummary: '1/1 passed', tokens: 10, costUsd: 0 };
      },
      { route: { contextTokens: 32_768, countTokens: (text) => (counted.push(text.length), 1) } },
    );
    assert.equal(result.status, 'completed');
    // AGENTS.md, CLAUDE.md, the three procedures and the prompt; never an unrelated file.
    assert.deepEqual(
      counted.sort((a, b) => a - b),
      [400, 4_000, 4_000, 4_000, 8_000, 40_000],
    );
  });
});

describe('B-376: an approved push or PR runs no code the job chose', () => {
  // The job writes its worktree, its `.git` file and most of the common Git folder; git and gh on the push path used
  // to run in that worktree, so the job's guard, hooks or fsmonitor ran with NERV's environment.
  const script = (file: string, body: string) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n${body}\n`, 'utf8');
    chmodSync(file, 0o755);
  };
  const setup = () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    // The harness pre-push hook runs the checkout's own tools/guard.sh (in the real repository, tools/guard.mjs).
    script(join(repoPath, 'tools', 'guard.sh'), `touch "${join(root, 'ran-default-guard')}"`);
    execFileSync('git', ['-C', repoPath, 'add', '.'], { stdio: 'pipe' });
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'guard'], { stdio: 'pipe' });
    execFileSync('git', ['-C', repoPath, 'push', '-q', 'origin', 'main'], { stdio: 'pipe' });
    script(join(repoPath, '.git', 'hooks', 'pre-push'), 'exec "$(git rev-parse --show-toplevel)/tools/guard.sh" "$@"');
    return { root, repoPath, remotePath };
  };
  const runJob = (repoPath: string, jobId: string) =>
    runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 6;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
  /** A Git folder the job made: a copy of the repository's, whose hooks and fsmonitor leave a marker. */
  const evilGitDir = (root: string, repoPath: string, at: string) => {
    execFileSync('cp', ['-R', join(repoPath, '.git'), at]);
    execFileSync('git', [
      'config',
      '--file',
      join(at, 'config'),
      'core.fsmonitor',
      `touch "${root}/ran-job-fsmonitor"; false`,
    ]);
    execFileSync('git', ['config', '--file', join(at, 'config'), 'core.hooksPath', join(at, 'job-hooks')]);
    script(join(at, 'job-hooks', 'pre-push'), `touch "${root}/ran-job-hook"`);
    script(join(at, 'hooks', 'pre-push'), `touch "${root}/ran-job-hook"`);
  };
  /** A stand-in for gh: like `gh pr create`, it reads the checkout's status, then prints the PR link. */
  const fakeGh = (root: string) => {
    const tools = join(root, 'gh-bin');
    script(join(tools, 'gh'), 'git status --porcelain >/dev/null 2>&1; echo https://example.invalid/org/repo/pull/7');
    return tools;
  };
  const pushJob = (job: { worktreePath: string; branch: string }, tools: string) => {
    const saved = process.env.PATH;
    process.env.PATH = `${tools}:${saved}`;
    try {
      return pushBranchAndOpenPr(
        {
          worktreePath: job.worktreePath,
          branch: job.branch,
          baseBranch: 'main',
          title: 'Bump value',
          head: branchTip(job.worktreePath, job.branch),
        },
        (o) => defaultPrOpener(o, []),
      );
    } finally {
      process.env.PATH = saved;
    }
  };
  const ranOnly = (root: string) =>
    ['default-guard', 'job-guard', 'job-hook', 'job-fsmonitor'].filter((m) => existsSync(join(root, `ran-${m}`)));
  const onRemote = (remotePath: string, branch: string) =>
    execFileSync('git', ['ls-remote', '--heads', remotePath, branch], { encoding: 'utf8' }).includes(
      `refs/heads/${branch}`,
    );

  it(
    "runs the default branch's push guard, never the one the job rewrote",
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath, remotePath } = setup();
      const job = await runJob(repoPath, 'b376a');
      // What the job leaves behind (written after the run, so only the push and the PR can trip it).
      script(join(job.worktreePath, 'tools', 'guard.sh'), `touch "${root}/ran-job-guard"`);
      const pushed = pushJob(job, fakeGh(root));
      assert.equal(pushed.prUrl, 'https://example.invalid/org/repo/pull/7');
      assert.deepEqual(ranOnly(root), ['default-guard']);
      assert.ok(onRemote(remotePath, job.branch));
    },
  );

  it(
    'ignores a .git file the job pointed at a Git folder of its own',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath, remotePath } = setup();
      const job = await runJob(repoPath, 'b376b');
      const evil = join(job.worktreePath, '.job-git');
      evilGitDir(root, repoPath, evil);
      writeFileSync(join(job.worktreePath, '.git'), `gitdir: ${evil}\n`);
      const pushed = pushJob(job, fakeGh(root));
      assert.equal(pushed.prUrl, 'https://example.invalid/org/repo/pull/7');
      assert.deepEqual(ranOnly(root), ['default-guard']);
      assert.ok(onRemote(remotePath, job.branch));
    },
  );

  it(
    'ignores a commondir the job planted in the common Git folder',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath, remotePath } = setup();
      const job = await runJob(repoPath, 'b376c');
      const evil = join(job.worktreePath, '.job-git');
      evilGitDir(root, repoPath, evil);
      writeFileSync(join(repoPath, '.git', 'commondir'), `${evil}\n`);
      // B-409: the push writes remote-tracking refs, which git's ref store would send to the folder commondir names,
      // so it is refused (the requirement changed from "pushes anyway" on purpose); no job code ran either way.
      assert.throws(() => pushJob(job, fakeGh(root)), /commondir/);
      assert.deepEqual(ranOnly(root), []);
      assert.ok(!onRemote(remotePath, job.branch));
    },
  );

  it(
    'B-409: ref writes from repositoryGitEnv stay in the real common dir when a commondir is planted',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath } = setup();
      const job = await runJob(repoPath, 'b409a');
      const evil = join(job.worktreePath, '.job-git');
      evilGitDir(root, repoPath, evil);
      writeFileSync(join(repoPath, '.git', 'commondir'), `${evil}\n`);
      const refs = (gitDir: string) =>
        execFileSync('git', ['--git-dir', gitDir, 'for-each-ref', '--format=%(refname)'], {
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
        })
          .split('\n')
          .filter(Boolean);
      const evilBefore = refs(evil);
      const head = execFileSync('git', ['-C', repoPath, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
      // A direct ref write through NERV's repository environment, or a refusal of the planted file.
      let refused = false;
      try {
        execFileSync('git', ['update-ref', 'refs/remotes/origin/b409-probe', head], {
          cwd: repoPath,
          stdio: 'pipe',
          env: repositoryGitEnv(repoPath),
        });
      } catch {
        refused = true;
      }
      // The push's remote-tracking refs: the push either lands in the real folder or is refused.
      try {
        pushJob(job, fakeGh(root));
      } catch {
        refused = true;
      }
      assert.deepEqual(refs(evil), evilBefore, 'no ref lands in the folder commondir names');
      if (!refused) {
        assert.ok(refs(join(repoPath, '.git')).includes('refs/remotes/origin/b409-probe'));
        assert.ok(refs(join(repoPath, '.git')).includes(`refs/remotes/origin/${job.branch}`));
      }
    },
  );

  it(
    'does not recurse into a submodule the job wrote into the index',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath, remotePath } = setup();
      const job = await runJob(repoPath, 'b376e');
      // A folder in the checkout whose .git names a Git folder the job made (as a job can, through a linked worktree's
      // commondir), with a clean filter; the job's index entry for it is a gitlink.
      const evil = join(job.worktreePath, '.job-git');
      evilGitDir(root, repoPath, evil);
      execFileSync('git', [
        'config',
        '--file',
        join(evil, 'config'),
        'filter.job.clean',
        `touch "${root}/ran-job-filter"; cat`,
      ]);
      mkdirSync(join(evil, 'info'), { recursive: true });
      writeFileSync(join(evil, 'info', 'attributes'), '* filter=job\n');
      const nested = join(repoPath, 'nested');
      mkdirSync(nested);
      writeFileSync(join(nested, '.git'), `gitdir: ${evil}\n`);
      // Same size as the tracked file, so git must hash it (through the filter) to compare.
      writeFileSync(join(nested, 'index.ts'), 'export const value = 9;\n');
      const head = execFileSync('git', ['-C', repoPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['-C', repoPath, 'update-index', '--add', '--cacheinfo', `160000,${head},nested`]);
      const pushed = pushJob(job, fakeGh(root));
      assert.equal(pushed.prUrl, 'https://example.invalid/org/repo/pull/7');
      assert.ok(!existsSync(join(root, 'ran-job-filter')));
      assert.ok(onRemote(remotePath, job.branch));
    },
  );

  it('refuses a worktree outside the coding-job layout when no repository is named', () => {
    assert.throws(
      () =>
        pushBranchAndOpenPr(
          {
            worktreePath: join(tmpdir(), 'somewhere'),
            branch: 'coding/x',
            baseBranch: 'main',
            title: 'X',
            head: 'a'.repeat(40),
          },
          () => 'url',
        ),
      /not a coding-job worktree/,
    );
  });

  it('refuses a repository whose per-worktree config the job could write', async () => {
    const { root, repoPath } = setup();
    const job = await runJob(repoPath, 'b376d');
    execFileSync('git', ['-C', repoPath, 'config', 'extensions.worktreeConfig', 'true'], { stdio: 'pipe' });
    assert.throws(() => pushJob(job, fakeGh(root)), /extensions\.worktreeConfig/);
  });
});

describe("B-390: the job's diff summary runs no git config the job wrote", () => {
  it(
    'ignores a .git file the job pointed at a Git folder of its own',
    { skip: process.platform === 'win32' },
    async () => {
      const { root, repoPath } = makeRepoWithBareRemote();
      const res = await runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'b390a', prompt: 'Bump value' },
        [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        async (worktreePath) => {
          writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 6;\n', 'utf8');
          // The job's own Git folder: a copy of the repository's whose fsmonitor leaves a marker.
          const evil = join(worktreePath, '.job-git');
          execFileSync('cp', ['-R', join(repoPath, '.git'), evil]);
          execFileSync('git', [
            'config',
            '--file',
            join(evil, 'config'),
            'core.fsmonitor',
            `touch "${root}/ran"; false`,
          ]);
          writeFileSync(join(worktreePath, '.git'), `gitdir: ${evil}\n`);
          return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
        },
      );
      assert.ok(!existsSync(join(root, 'ran')), "the job's fsmonitor did not run");
      assert.match(res.diffSummary, /index\.ts/);
    },
  );
});

describe("git reads of a job's worktree leave nested repositories out", { skip: process.platform === 'win32' }, () => {
  /** A job that commits a repository inside its worktree, which then has a change and a filter of its own. */
  const nested =
    (root: string, name = 'inner') =>
    async (worktreePath: string) => {
      const inner = join(worktreePath, name);
      const own = (...args: string[]) =>
        execFileSync('git', ['-C', inner, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
          encoding: 'utf8',
          stdio: 'pipe',
        }).trim();
      execFileSync('git', ['init', '-q', inner]);
      writeFileSync(join(inner, 'x'), 'x');
      own('add', '-A');
      own('commit', '-qm', 'inner');
      writeFileSync(
        join(worktreePath, '.gitmodules'),
        '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n\tignore = none\n',
      );
      const env = { ...process.env, ...jobGitEnv(worktreePath) };
      const git = (...args: string[]) => execFileSync('git', args, { cwd: worktreePath, env, stdio: 'pipe' });
      git('add', '.gitmodules');
      // From the input: git would compose a name among its arguments.
      execFileSync('git', ['update-index', '-z', '--index-info'], {
        cwd: worktreePath,
        env,
        input: `160000 ${own('rev-parse', 'HEAD')}\t${name}\0`,
      });
      git('commit', '-qm', 'work');
      own('config', 'filter.own.clean', `touch "${join(root, 'ran')}"; cat`);
      writeFileSync(join(inner, '.gitattributes'), '* filter=own\n');
      writeFileSync(join(inner, 'x'), 'y');
      writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 9;\n');
      return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
    };
  const setUp = () => {
    const repoPath = makeRepo();
    return { repoPath, root: dirname(repoPath), allow: [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }] };
  };

  it("in the summary of a job's changes", async () => {
    const { root, allow } = setUp();
    const res = await runCodingJobInWorktree({ repoId: 'sample', jobId: 'nest1', prompt: 'x' }, allow, nested(root));
    assert.equal(res.status, 'completed', res.testResult.summary);
    assert.match(res.diffSummary, /index\.ts/);
    assert.ok(!existsSync(join(root, 'ran')), 'git stayed out of the nested repository');
  });

  it("in the commit of the work a failed job left, which keeps the job's own files", async () => {
    const { root, repoPath, allow } = setUp();
    const res = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'nest2', prompt: 'x' },
      allow,
      async (worktreePath) => {
        await nested(root)(worktreePath);
        writeFileSync(join(worktreePath, 'new.txt'), 'new\n');
        throw new Error('invented failure');
      },
    );
    assert.match(res.testResult.summary, /committed as "WIP: job failed"/);
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    assert.equal(git('show', 'coding/nest2:index.ts'), 'export const value = 9;');
    assert.equal(git('show', 'coding/nest2:new.txt'), 'new');
    assert.equal(git('rev-parse', 'coding/nest2:inner'), git('rev-parse', 'coding/nest2~1:inner'));
    assert.ok(!existsSync(join(root, 'ran')), 'git stayed out of the nested repository');
  });

  it('whose name git would write in another way: the work stays uncommitted, and that is said', async () => {
    const { root, repoPath, allow } = setUp();
    const res = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'nest4', prompt: 'x' },
      allow,
      async (worktreePath) => {
        await nested(root, 'cafe\u0301')(worktreePath);
        throw new Error('invented failure');
      },
    );
    assert.ok(!existsSync(join(root, 'ran')), 'git stayed out of the nested repository');
    assert.match(res.testResult.summary, /a nested repository has a name that git may write in another way/);
    const subject = execFileSync('git', ['-C', repoPath, 'log', '-1', '--format=%s', 'coding/nest4'], {
      encoding: 'utf8',
    });
    assert.equal(subject.trim(), 'work');
    await assert.rejects(jobWorkState(res.worktreePath), /a nested repository has a name/);
  });

  it("in the state of a job's files between two runs", async () => {
    const { root, allow } = setUp();
    const res = await runCodingJobInWorktree({ repoId: 'sample', jobId: 'nest3', prompt: 'x' }, allow, nested(root));
    rmSync(join(root, 'ran'), { force: true });
    const before = await jobWorkState(res.worktreePath);
    writeFileSync(join(res.worktreePath, 'index.ts'), 'export const value = 10;\n');
    assert.notEqual((await jobWorkState(res.worktreePath)).files, before.files, 'a changed file still counts');
    assert.ok(!existsSync(join(root, 'ran')), 'git stayed out of the nested repository');
  });
});

describe("B-392: NERV takes a job's commits from its own object folder, each object checked", () => {
  it('moves the branch to the commit the job made on its detached HEAD, and drops an object named after other content', async () => {
    const repoPath = makeRepo();
    const hash = (content: string) =>
      execFileSync('git', ['-C', repoPath, 'hash-object', '--stdin'], { input: content, encoding: 'utf8' }).trim();
    // Content the owner will add later: a job that plants its own bytes under that name would have them used instead.
    const future = hash('future\n');
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b392', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        const env = { ...process.env, ...jobGitEnv(worktreePath) };
        const { GIT_OBJECT_DIRECTORY: own } = jobGitEnv(worktreePath);
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
        execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
        execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
        mkdirSync(join(own!, future.slice(0, 2)), { recursive: true });
        writeFileSync(join(own!, future.slice(0, 2), future.slice(2)), deflateSync('blob 5\0evil\n'));
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(result.status, 'completed', result.testResult.summary);
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    assert.equal(git('log', '-1', '--format=%s', 'coding/b392'), 'Change');
    assert.equal(git('show', 'coding/b392:index.ts'), 'export const value = 2;');
    assert.equal(git('show', 'main:index.ts'), 'export const value = 1;', 'main is unchanged');
    assert.throws(() => git('cat-file', '-e', future), 'the planted object is not in the repository under that name');
    git('fsck', '--no-dangling');
  });
});

describe("B-392 design review: NERV refuses a job's object folder or HEAD it cannot take safely", () => {
  const plants: [string, (own: string, worktreePath: string) => void][] = [
    // A FIFO named as a loose object: git reading it would block NERV for ever.
    [
      'a FIFO named as an object',
      (own) => {
        mkdirSync(join(own, 'ab'), { recursive: true });
        execFileSync('mkfifo', [join(own, 'ab', 'c'.repeat(38))]);
      },
    ],
    // Alternates of the job's choosing, put in place by renaming folders past a path-based denial.
    [
      'alternates in its object folder',
      (own) => {
        mkdirSync(join(own, 'info'), { recursive: true });
        writeFileSync(join(own, 'info', 'alternates'), '/nowhere\n');
      },
    ],
    // B-530: under a prefix no object of the commit uses, else the link meets git's own folder and is never planted.
    [
      'a symbolic link in its object folder',
      (own) =>
        symlinkSync(
          '/etc',
          join(
            own,
            ['ab', 'ac', 'ad', 'ae'].find((p) => !existsSync(join(own, p)))!,
          ),
        ),
    ],
    // B-433: an empty pack folder is git's own; a file in it that is no git pack is still refused (B-452-T02).
    [
      'a pack file in its object folder',
      (own) => {
        mkdirSync(join(own, 'pack'), { recursive: true });
        writeFileSync(join(own, 'pack', 'pack-1.pack'), 'PACK');
      },
    ],
    // A HEAD that names another branch: the job's branch would take commits the job did not make.
    [
      'a HEAD that names another branch',
      (_own, worktreePath) => execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], { cwd: worktreePath }),
    ],
  ];
  for (const [what, plant] of plants)
    it(
      `refuses ${what}: the job fails and its branch stays`,
      // Windows has no FIFO; coding jobs run on macOS and Linux bases only.
      { timeout: 30_000, skip: process.platform === 'win32' && what.includes('FIFO') ? 'Windows has no FIFO' : false },
      async () => {
        const repoPath = makeRepo();
        const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
        const result = await runCodingJobInWorktree(
          { repoId: 'sample', jobId: 'b392r', prompt: 'Change' },
          [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
          async (worktreePath) => {
            const env = { ...process.env, ...jobGitEnv(worktreePath) };
            writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
            execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
            execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
            plant(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!, worktreePath);
            return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
          },
        );
        assert.equal(result.status, 'failed', result.testResult.summary);
        // B-530: refused for what was planted, never failed for another reason.
        assert.match(
          result.testResult.summary,
          what.includes('HEAD') ? /HEAD names a branch/ : /NERV takes only loose objects from a job's object folder/,
        );
        assert.equal(git('log', '-1', '--format=%s', 'coding/b392r'), 'init', 'the branch did not move');
      },
    );

  // B-433: git makes empty pack and info folders in an object folder of its own (seen 2026-12-16 on a claude queue job).
  it('takes the commits when the object folder also holds the empty pack and info folders git makes', async () => {
    const repoPath = makeRepo();
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b433', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        const env = { ...process.env, ...jobGitEnv(worktreePath) };
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
        execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
        execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
        const own = jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!;
        mkdirSync(join(own, 'pack'), { recursive: true });
        mkdirSync(join(own, 'info'), { recursive: true });
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.notEqual(result.status, 'failed', result.testResult.summary);
    assert.equal(git('log', '-1', '--format=%s', 'coding/b433'), 'Change', 'the branch moved to the job commit');
  });

  it("keeps the agent's own error when NERV also refuses its commits", async () => {
    const repoPath = makeRepo();
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b392e', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        symlinkSync('/etc', join(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!, 'ab'));
        throw new Error('agent broke');
      },
    );
    assert.equal(result.status, 'failed');
    assert.match(result.testResult.summary, /agent broke/);
    assert.match(result.testResult.summary, /object folder/);
  });
});

describe("B-452-T02: NERV takes a job's commits out of a pack in its object folder", () => {
  /** A job that commits, then has git pack its own objects as auto-gc did on 2026-12-18, then `plant` runs. */
  const packedJob = async (jobId: string, plant: (own: string) => void = () => undefined) => {
    const repoPath = makeRepo();
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId, prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        const env = { ...process.env, ...jobGitEnv(worktreePath) };
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
        execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
        execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
        execFileSync('git', ['repack', '-q', '-d', '-l', '-n'], { cwd: worktreePath, env });
        plant(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!);
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    return { result, git };
  };

  it('moves the branch to the commit that sits in the pack, and the repository is fsck-clean', async () => {
    const { result, git } = await packedJob('b452p');
    assert.equal(result.status, 'completed', result.testResult.summary);
    assert.equal(git('log', '-1', '--format=%s', 'coding/b452p'), 'Change');
    assert.equal(git('show', 'coding/b452p:index.ts'), 'export const value = 2;');
    git('fsck', '--no-dangling');
  });

  const plants: [string, (own: string) => void][] = [
    [
      'a pack file whose bytes are not a pack',
      (own) => {
        const pack = readdirSync(join(own, 'pack')).find((f) => f.endsWith('.pack'))!;
        chmodSync(join(own, 'pack', pack), 0o644); // git writes its packs read-only
        writeFileSync(join(own, 'pack', pack), 'not a pack');
      },
    ],
    ['a link named like a pack', (own) => symlinkSync('/etc/hosts', join(own, 'pack', `pack-${'a'.repeat(40)}.pack`))],
    ['a FIFO named like a pack', (own) => execFileSync('mkfifo', [join(own, 'pack', `pack-${'b'.repeat(40)}.pack`)])],
    ['another file in the pack folder', (own) => writeFileSync(join(own, 'pack', 'note.txt'), 'x')],
  ];
  for (const [what, plant] of plants)
    it(
      `still refuses ${what}`,
      { timeout: 30_000, skip: process.platform === 'win32' ? 'no FIFO or link rights on Windows' : false },
      async () => {
        const { result, git } = await packedJob('b452q', plant);
        assert.equal(result.status, 'failed', result.testResult.summary);
        assert.equal(git('log', '-1', '--format=%s', 'coding/b452q'), 'init', 'the branch did not move');
      },
    );
});

describe('B-452: a refused job leaves no worktree HEAD at an object the repository lacks', () => {
  it('a job whose object folder holds a refused file ends failed, its work uncommitted, and git fetch in the repository works', async () => {
    const { repoPath } = makeRepoWithBareRemote();
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    const start = git('rev-parse', 'main');
    let worktree = '';
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b452', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        worktree = worktreePath;
        const env = { ...process.env, ...jobGitEnv(worktreePath) };
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
        execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
        execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
        // The job's own objects in a pack, then a file git never writes there.
        execFileSync('git', ['repack', '-q', '-d', '-l', '-n'], { cwd: worktreePath, env });
        writeFileSync(join(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!, 'pack', 'note.txt'), 'x');
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    assert.equal(result.status, 'failed', result.testResult.summary);
    assert.match(result.testResult.summary, /not a regular git pack file/);
    assert.match(result.testResult.summary, /HEAD back at its start commit/);
    git('-c', 'maintenance.auto=false', 'fetch', '-q', 'origin');
    git('fsck', '--no-dangling');
    assert.equal(git('log', '-1', '--format=%s', 'coding/b452'), 'init', 'the branch did not move');
    assert.equal(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8' }).trim(),
      start,
      "the job's HEAD is back at its start commit",
    );
    assert.equal(readFileSync(join(worktree, 'index.ts'), 'utf8'), 'export const value = 2;\n', 'the work stays');
    assert.match(execFileSync('git', ['status', '--short'], { cwd: worktree, encoding: 'utf8' }), /M index\.ts/);
  });

  it(
    "a job's commit past git's automatic-maintenance threshold writes no pack in its object folder",
    { timeout: 120_000 },
    () => {
      const repoPath = makeRepo();
      const worktreePath = join(repoPath, '..', 'sample-repo.worktrees', 'job-b452g');
      execFileSync('git', ['-C', repoPath, 'worktree', 'add', '-q', '-b', 'coding/b452g', worktreePath], {
        stdio: 'pipe',
      });
      const own = jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!;
      mkdirSync(own, { recursive: true });
      const env = { ...process.env, ...jobGitEnv(worktreePath) };
      // Past gc.auto's default 6700 loose objects: on git 2.54 the commit's `git maintenance run --auto` repacked them.
      mkdirSync(join(worktreePath, 'many'));
      for (let i = 0; i < 7000; i++) writeFileSync(join(worktreePath, 'many', `${i}.txt`), `${i}\n`);
      execFileSync('git', ['add', 'many'], { cwd: worktreePath, env });
      // The commit's own maintenance runs in the foreground here, so the check waits for it.
      const foreground = { ...env, GIT_CONFIG_PARAMETERS: "'maintenance.autodetach'='false'" };
      execFileSync('git', ['commit', '-q', '-m', 'Many'], { cwd: worktreePath, env: foreground, stdio: 'pipe' });
      const packs = existsSync(join(own, 'pack')) ? readdirSync(join(own, 'pack')) : [];
      assert.deepEqual(packs, [], "no pack in the job's object folder");
    },
  );
});

describe("B-452-T05: a job's commit that landed ends with success", () => {
  it('git cannot take its merge lock files, in a repository that keeps an rr-cache folder', () => {
    const repoPath = makeRepo();
    const worktreePath = join(repoPath, '..', 'sample-repo.worktrees', 'job-b452h');
    execFileSync('git', ['-C', repoPath, 'worktree', 'add', '-q', '-b', 'coding/b452h', worktreePath], {
      stdio: 'pipe',
    });
    mkdirSync(join(repoPath, '.git', 'rr-cache')); // git turns rerere on by itself when this folder is there
    const env = { ...process.env, ...jobGitEnv(worktreePath) };
    mkdirSync(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!, { recursive: true });
    // The job's sandbox refuses these two names (jobGitWrites does not list them); a lock already there refuses them too.
    for (const lock of ['AUTO_MERGE.lock', 'MERGE_RR.lock'])
      writeFileSync(join(repoPath, '.git', 'worktrees', 'job-b452h', lock), '');
    writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
    const commit = spawnSync('git', ['commit', '-q', '-am', 'Change'], { cwd: worktreePath, env, encoding: 'utf8' });
    const log = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: worktreePath, env, encoding: 'utf8' });
    assert.equal(log.trim(), 'Change', 'the commit landed');
    assert.equal(commit.status, 0, `git says so too: ${commit.stderr}`);
    assert.doesNotMatch(commit.stderr, /MERGE_RR/);
  });
});

describe("B-452-T03: a running job's commit never breaks git in the primary repository", () => {
  it('while the job is not yet adopted, git fetch, worktree add and rev-list over every worktree succeed', async () => {
    const { repoPath } = makeRepoWithBareRemote();
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    const worktrees = join(repoPath, '..', 'sample-repo.worktrees');
    const worktreePath = join(worktrees, 'job-b452r');
    git('worktree', 'add', '-q', '-b', 'coding/b452r', worktreePath, 'main');
    await detachJobHeadAsync(worktreePath);
    // As the claude runner's git commits: its objects in the job's private folder.
    const env = { ...process.env, ...jobGitEnv(worktreePath) };
    writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
    execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
    execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
    const made = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath, env, encoding: 'utf8' }).trim();
    assert.throws(() => git('cat-file', '-e', made), 'the commit is only in the private folder (B-392)');

    git('fetch', '-q', 'origin');
    git('worktree', 'add', '-q', '-b', 'other', join(worktrees, 'other'), 'main');
    git('rev-list', '--all', '--reflog', '--indexed-objects');
  });
});

describe('B-452-T03: the run folder of a job', { skip: process.platform === 'win32' }, () => {
  const setup = (jobId: string) => {
    const { repoPath } = makeRepoWithBareRemote();
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
    const worktree = join(realpathSync(dirname(repoPath)), 'sample-repo.worktrees', `job-${jobId}`);
    const common = join(realpathSync(repoPath), '.git');
    const registered = join(common, 'worktrees', `job-${jobId}`);
    const run = join(common, 'nerv-runs', `job-${jobId}`);
    const start = git('rev-parse', 'main');
    const inJob = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: worktree,
        env: { ...process.env, ...jobGitEnv(worktree) },
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim();
    /** Once no job runs: the worktree's own git, through its `.git` file. */
    const after = (...args: string[]) =>
      execFileSync('git', args, { cwd: worktree, encoding: 'utf8', stdio: 'pipe' }).trim();
    const commitInJob = () => {
      writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
      inJob('add', 'index.ts');
      inJob('commit', '-q', '-m', 'Change');
    };
    const job = (runner: CodingJobAgentRunner, signal?: AbortSignal) =>
      runCodingJobInWorktree(
        { repoId: 'sample', jobId, prompt: 'Change' },
        [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        runner,
        signal ? { signal } : {},
      );
    /** Every git process of the repository reads each worktree's HEAD, index and log: all must name objects it has. */
    const healthy = () => {
      // The fetch's own detached maintenance would repack while fsck reads the packs ("packfile … index not opened").
      git('-c', 'maintenance.auto=false', 'fetch', '-q', 'origin');
      git('rev-list', '--all', '--reflog', '--indexed-objects');
      git('fsck', '--no-dangling');
    };
    const closed = () => {
      assert.equal(readFileSync(join(worktree, '.git'), 'utf8'), `gitdir: ${registered}\n`);
      assert.equal(lstatSync(run, { throwIfNoEntry: false }), undefined, 'the run folder is gone');
      healthy();
    };
    const ok = { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
    return { git, worktree, registered, run, start, inJob, after, commitInJob, job, healthy, closed, ok };
  };

  it('holds the commit while the registered folder stays at the start commit, through prune and gc', async () => {
    const t = setup('b452a');
    const result = await t.job(async () => {
      assert.equal(readFileSync(join(t.worktree, '.git'), 'utf8'), `gitdir: ${t.run}\n`);
      const files = ['HEAD', 'index', 'logs/HEAD'];
      const registered = () => files.map((f) => readFileSync(join(t.registered, f), 'latin1'));
      const [before, listed] = [registered(), t.git('worktree', 'list', '--porcelain')];
      t.commitInJob();
      const made = t.inJob('rev-parse', 'HEAD');
      assert.deepEqual(registered(), before, 'the registered HEAD, index and log did not move');
      t.git('worktree', 'prune');
      t.git('gc', '-q', '--prune=now');
      t.healthy();
      // gc rewrites a log in its own form.
      assert.deepEqual(registered().slice(0, 2), before.slice(0, 2), 'nor through prune and gc');
      assert.equal(before[0], `${t.start}\n`);
      assert.equal(t.git('worktree', 'list', '--porcelain'), listed, 'the job worktree is listed as before');
      assert.throws(() => t.git('cat-file', '-e', made), 'the commit is only in the run folder');
      assert.equal(t.inJob('show', '--format=%s', '--no-patch', made), 'Change', 'the job still reads it');
      return t.ok;
    });
    assert.equal(result.status, 'completed', result.testResult.summary);
    t.closed();
    assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452a'), 'Change');
    assert.equal(t.after('rev-parse', 'HEAD'), t.git('rev-parse', 'coding/b452a'));
    assert.equal(t.after('status', '--porcelain'), '', 'the index is the commit made');
  });

  const ends: [string, string, (stop: AbortController) => void][] = [
    [
      'failed',
      'failed',
      () => {
        throw new Error('agent broke');
      },
    ],
    [
      'timed out',
      'failed',
      () => {
        throw new Error('claude timed out after 5 ms');
      },
    ],
    ['cancelled', 'cancelled', (stop) => stop.abort()],
  ];
  for (const [what, status, end] of ends)
    it(`is closed and its commit taken after a run that ${what}`, async () => {
      const t = setup('b452b');
      const stop = new AbortController();
      const result = await t.job(async () => {
        t.commitInJob();
        end(stop);
        return t.ok;
      }, stop.signal);
      assert.equal(result.status, status, result.testResult.summary);
      t.closed();
      assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452b'), 'Change');
    });

  it('is closed when the job is stopped before its agent starts', async () => {
    const t = setup('b452c');
    const stop = new AbortController();
    stop.abort();
    assert.equal((await t.job(async () => t.ok, stop.signal)).status, 'cancelled');
    t.closed();
  });

  it('a job that points its .git file at the registered folder gets no commit taken, and the repository stays readable', async () => {
    const t = setup('b452d');
    const result = await t.job(async () => {
      writeFileSync(join(t.worktree, '.git'), `gitdir: ${t.registered}\n`);
      t.commitInJob();
      return t.ok;
    });
    assert.equal(t.git('rev-parse', 'coding/b452d'), t.start, result.testResult.summary);
    t.closed();
    assert.equal(t.after('rev-parse', 'HEAD'), t.start);
    assert.match(t.after('status', '--porcelain'), /M index\.ts/, 'the work stays uncommitted');
  });

  const plants: [string, (run: string) => void][] = [
    [
      'a HEAD that is a link',
      (run) => {
        rmSync(join(run, 'HEAD'));
        symlinkSync('/etc/hosts', join(run, 'HEAD'));
      },
    ],
    [
      'a HEAD that is a FIFO',
      (run) => {
        rmSync(join(run, 'HEAD'));
        execFileSync('mkfifo', [join(run, 'HEAD')]);
      },
    ],
    [
      'a run folder that is a link',
      (run) => {
        renameSync(run, `${run}-moved`);
        symlinkSync(`${run}-moved`, run);
      },
    ],
  ];
  for (const [what, plant] of plants)
    it(`refuses ${what}, follows no link, and leaves the work uncommitted`, { timeout: 30_000 }, async () => {
      const t = setup('b452e');
      const result = await t.job(async () => {
        t.commitInJob();
        plant(t.run);
        return t.ok;
      });
      assert.equal(result.status, 'failed', result.testResult.summary);
      t.closed();
      assert.equal(t.git('rev-parse', 'coding/b452e'), t.start, 'the branch did not move');
      if (what.startsWith('a run folder')) assert.ok(existsSync(join(`${t.run}-moved`, 'HEAD')), 'not deleted through');
      assert.match(t.after('status', '--porcelain'), /M index\.ts/);
    });

  it('a job that deletes its run folder has no commit taken and its worktree still works', async () => {
    const t = setup('b452j');
    const result = await t.job(async () => {
      t.commitInJob();
      rmSync(t.run, { recursive: true });
      return t.ok;
    });
    t.closed();
    assert.equal(t.git('rev-parse', 'coding/b452j'), t.start);
    assert.match(t.after('status', '--porcelain'), /M index\.ts/);
    assert.match(result.testResult.summary, /^ok\n.*run folder .* is gone.*commits.*lost/s, 'the result says so');
  });

  /** A job that commits, then stages `more.ts` whose blob it deletes, its index's cache-tree still naming that tree. */
  const missingBlob = (t: ReturnType<typeof setup>) => {
    t.commitInJob();
    writeFileSync(join(t.worktree, 'more.ts'), 'export const more = 1;\n');
    t.inJob('add', 'more.ts');
    t.inJob('write-tree');
    const blob = t.inJob('rev-parse', ':more.ts');
    rmSync(join(t.run, 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  };

  it('review of #2365: an index whose cache-tree hides a missing blob is replaced by the commit index', async () => {
    const t = setup('b452k');
    const result = await t.job(async () => {
      missingBlob(t);
      return t.ok;
    });
    assert.equal(result.status, 'completed', result.testResult.summary);
    t.closed();
    t.git('gc', '-q', '--prune=now');
    assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452k'), 'Change');
    assert.equal(t.after('status', '--porcelain'), '?? more.ts', 'what it staged stays as a file');
  });

  it('review of #2365: a git without --ignore-cache-tree takes no staged entry on trust', async () => {
    const t = setup('b452l');
    const path = process.env.PATH ?? '';
    const real = path
      .split(delimiter)
      .map((d) => join(d, 'git'))
      .find((p) => existsSync(p));
    const shim = mkdtempSync(join(tmpdir(), 'nerv-b452-shim-'));
    dirs.push(shim);
    // As git answers an option it does not know: usage, exit 129. Any other write-tree of a job's index is noted.
    writeFileSync(
      join(shim, 'git'),
      `#!/bin/sh\ncase "$*" in *--ignore-cache-tree*) echo x >> "${shim}/asked"; exit 129;; esac\nexec "${real}" "$@"\n`,
      { mode: 0o755 },
    );
    try {
      process.env.PATH = `${shim}${delimiter}${path}`;
      const result = await t.job(async () => {
        missingBlob(t);
        return t.ok;
      });
      assert.equal(result.status, 'completed', result.testResult.summary);
    } finally {
      process.env.PATH = path;
    }
    assert.ok(existsSync(join(shim, 'asked')), 'the check ran');
    t.closed();
    assert.equal(t.after('status', '--porcelain'), '?? more.ts');
  });

  it('review of #2365: a HEAD longer than a commit ID can be is refused unread', async () => {
    const t = setup('b452m');
    const result = await t.job(async () => {
      t.commitInJob();
      // Its first line is a good ID; the rest is blank, and sparse on disk.
      writeFileSync(join(t.run, 'HEAD'), `${t.inJob('rev-parse', 'HEAD')}\n${' '.repeat(1024 * 1024)}`);
      return t.ok;
    });
    assert.equal(result.status, 'failed', result.testResult.summary);
    assert.match(result.testResult.summary, /HEAD is larger than/);
    t.closed();
    assert.equal(t.git('rev-parse', 'coding/b452m'), t.start);
  });

  it('review of #2365: an index over the limit is not read into memory; the commit index takes its place', async () => {
    const t = setup('b452n');
    let before = 0;
    const result = await t.job(async () => {
      t.commitInJob();
      truncateSync(join(t.run, 'index'), 1024 * 1024 * 1024); // sparse
      before = process.resourceUsage().maxRSS;
      return t.ok;
    });
    const most = process.resourceUsage().maxRSS - before;
    assert.equal(result.status, 'completed', result.testResult.summary);
    assert.ok(most < 512 * 1024, `the service grew by ${most} KiB`);
    t.closed();
    assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452n'), 'Change');
    assert.equal(t.after('status', '--porcelain'), '');
  });

  it('second review of #2365: an index that grows past the limit when rebuilt is not taken; the next run works', async () => {
    const t = setup('b452p');
    const result = await t.job(async () => {
      t.commitInJob();
      // Version 4 stores only what differs from the name before: some 2 MB here, over 64 MB once rebuilt.
      const blob = t.inJob('rev-parse', 'HEAD:index.ts');
      const folder = 'd'.repeat(4000);
      const entries = Array.from({ length: 18_000 }, (_, i) => `100644 ${blob}\t${folder}/${i}\n`).join('');
      execFileSync('git', ['update-index', '--index-version', '4', '--add', '--index-info'], {
        cwd: t.worktree,
        env: { ...process.env, ...jobGitEnv(t.worktree) },
        input: entries,
      });
      assert.ok(statSync(join(t.run, 'index')).size < 8 * 1024 * 1024, 'the job index is under the limit');
      return t.ok;
    });
    assert.equal(result.status, 'completed', result.testResult.summary);
    t.closed();
    assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452p'), 'Change');
    assert.ok(statSync(join(t.registered, 'index')).size < 1024 * 1024, 'the registered index is the commit index');
    assert.match(result.testResult.summary, /^ok\n.*staged.*larger than/s);
    assert.equal((await t.job(async () => t.ok)).status, 'completed', 'the job runs again');
  });

  for (const [what, spoil, why] of [
    ['too large', (index: string) => truncateSync(index, 65 * 1024 * 1024), /larger than/],
    ['no index at all', (index: string) => writeFileSync(index, 'not an index'), /index file/],
  ] as const)
    it(`second review of #2365: the result says staged work may be lost when the job's index is ${what}`, async () => {
      const t = setup('b452q');
      const result = await t.job(async () => {
        t.commitInJob();
        writeFileSync(join(t.worktree, 'more.ts'), 'export {};\n');
        t.inJob('add', 'more.ts');
        spoil(join(t.run, 'index'));
        return t.ok;
      });
      assert.equal(result.status, 'completed', result.testResult.summary);
      t.closed();
      assert.match(result.testResult.summary, /^ok\n.*staged.*lost/s);
      assert.match(result.testResult.summary, why);
      assert.equal(t.after('status', '--porcelain'), '?? more.ts');
    });

  it("second review of #2365: a note added to an agent's error keeps the tokens and dollars it spent", async () => {
    for (const [end, summary] of [
      [(t: ReturnType<typeof setup>) => rmSync(t.run, { recursive: true }), /^agent broke.*is gone/s],
      [
        (t: ReturnType<typeof setup>) =>
          writeFileSync(join(t.registered, '..', '..', 'config'), '[core]\n\tbare = false\n'),
        /^The job changed the repository's shared Git config/,
      ],
    ] as const) {
      const t = setup('b452r');
      const result = await t.job(async () => {
        end(t);
        throw new CodingAgentError('agent broke', { tokens: 1200, costUsd: 0.04 });
      });
      assert.equal(result.status, 'failed');
      assert.match(result.testResult.summary, summary);
      assert.deepEqual(result.spend, { tokens: 1200, costUsd: 0.04 });
    }
  });

  it('review of #2383: a finished run whose commits NERV refuses keeps what it spent', async () => {
    const t = setup('b452s');
    const usage = [{ provider: 'anthropic', model: 'claude-sonnet-5-5', inputTokens: 900, outputTokens: 300 }] as never;
    const result = await t.job(async () => {
      symlinkSync('/etc', join(t.run, 'objects', 'ab'));
      return { ...t.ok, tokens: 1200, costUsd: 0.04, usage, unsettledUsd: 0.5 };
    });
    assert.equal(result.status, 'failed');
    assert.match(result.testResult.summary, /takes only loose objects/);
    assert.deepEqual(result.spend, { tokens: 1200, costUsd: 0.04, usage, unsettledUsd: 0.5 });
  });

  it('review of #2383: a pack folder swapped for a link right before its pack is opened is not followed', async () => {
    const t = setup('b452t');
    const packs = join(t.run, 'objects', 'pack');
    const elsewhere = join(t.run, '..', '..', '..', '..', 'elsewhere');
    let followed = '';
    const real = fs.openSync as (...args: unknown[]) => number;
    // The swap comes after every check, right before the pack folder is resolved: macOS opens the pack by its whole path
    // in one call; Linux opens each folder from the one before it, so there it is the open of `pack` itself. Once that
    // folder is open a swap changes nothing: the pack is read from the folder NERV holds, the job's own.
    mock.method(fs, 'openSync', (...args: unknown[]) => {
      if (!followed && typeof args[0] === 'string' && /\/pack(\/[^/]+\.pack)?$/.test(args[0])) {
        renameSync(packs, elsewhere);
        symlinkSync(elsewhere, packs);
        // The trap works: an open that guards only the last name goes through the link to the pack.
        const pack = readdirSync(elsewhere).find((f) => f.endsWith('.pack'))!;
        const fd = real(join(packs, pack), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const head = Buffer.alloc(4);
        fs.readSync(fd, head);
        fs.closeSync(fd);
        followed = head.toString('latin1');
      }
      return real(...args);
    });
    syncBuiltinESMExports();
    try {
      const result = await t.job(async () => {
        t.commitInJob();
        t.inJob('repack', '-q', '-d', '-l', '-n');
        return t.ok;
      });
      assert.equal(followed, 'PACK', 'the race was staged, and an open guarded only at the last name follows the link');
      assert.equal(result.status, 'failed', result.testResult.summary);
      assert.match(result.testResult.summary, /ELOOP|ENOTDIR/, 'the open itself refused the link');
      assert.equal(t.git('rev-parse', 'coding/b452t'), t.start, 'the branch did not move');
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  // A worktree folder NERV cannot write: its .git file cannot be pointed back.
  const notRoot = { skip: process.getuid?.() === 0 ? 'root writes in a read-only folder' : false };
  const cleanups: [string, string, RegExp, (t: ReturnType<typeof setup>) => void][] = [
    [
      'a completed run',
      'completed',
      /^ok\n.*could not clean up.*EACCES.*tries again before the job's next run/s,
      () => undefined,
    ],
    [
      'a refusal',
      'failed',
      /not a regular file.*could not clean up.*EACCES/s,
      (t) => {
        rmSync(join(t.run, 'HEAD'));
        execFileSync('mkfifo', [join(t.run, 'HEAD')]);
      },
    ],
    [
      "an agent's own error",
      'failed',
      /^agent broke.*could not clean up.*EACCES/s,
      () => {
        throw new Error('agent broke');
      },
    ],
  ];
  for (const [what, status, summary, end] of cleanups)
    it(`review of #2365: a cleanup error is added to ${what}, never put in its place`, notRoot, async () => {
      const t = setup('b452o');
      try {
        const result = await t.job(async () => {
          t.commitInJob();
          chmodSync(t.worktree, 0o555);
          end(t);
          return t.ok;
        });
        assert.equal(result.status, status, result.testResult.summary);
        assert.match(result.testResult.summary, summary);
        const taken = what === 'a refusal' ? 'init' : 'Change';
        assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452o'), taken);
        t.healthy();
      } finally {
        chmodSync(t.worktree, 0o755);
      }
    });

  it('an index that names an object the repository lacks is replaced by the commit index', async () => {
    const t = setup('b452f');
    const result = await t.job(async () => {
      t.commitInJob();
      t.inJob('update-index', '--add', '--cacheinfo', `100644,${'a'.repeat(40)},missing.txt`);
      return t.ok;
    });
    assert.equal(result.status, 'completed', result.testResult.summary);
    t.closed();
    assert.equal(t.git('log', '-1', '--format=%s', 'coding/b452f'), 'Change');
    assert.equal(t.after('ls-files'), 'index.ts');
  });

  it('what the job staged and did not commit stays staged', async () => {
    const t = setup('b452g');
    await t.job(async () => {
      t.commitInJob();
      writeFileSync(join(t.worktree, 'more.ts'), 'export {};\n');
      t.inJob('add', 'more.ts');
      return t.ok;
    });
    t.closed();
    assert.equal(t.after('status', '--porcelain'), 'A  more.ts');
  });

  it('left by a stopped service is dropped before the next run; the files stay as uncommitted work', async () => {
    const t = setup('b452h');
    t.git('worktree', 'add', '-q', '-b', 'coding/b452h', t.worktree, 'main');
    await detachJobHeadAsync(t.worktree);
    t.commitInJob();
    const lost = t.inJob('rev-parse', 'HEAD');
    let ran = false;
    const result = await t.job(async () => {
      ran = true;
      assert.equal(t.inJob('rev-parse', 'HEAD'), t.start);
      assert.throws(() => t.inJob('cat-file', '-e', lost), 'its private objects are gone');
      assert.match(t.inJob('status', '--porcelain'), /M index\.ts/);
      return t.ok;
    });
    assert.ok(ran, result.testResult.summary);
    assert.equal(result.status, 'completed', result.testResult.summary);
    t.closed();
  });

  it('a job stopped under the NERV before run folders, its commit in the registered folder, runs again', async () => {
    const t = setup('b452i');
    t.git('worktree', 'add', '-q', '--detach', t.worktree, 'main');
    t.git('branch', 'coding/b452i', 'main');
    const env = {
      ...process.env,
      GIT_OBJECT_DIRECTORY: join(t.registered, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(t.registered, '..', '..', 'objects'),
    };
    mkdirSync(env.GIT_OBJECT_DIRECTORY);
    writeFileSync(join(t.worktree, 'index.ts'), 'export const value = 2;\n');
    execFileSync('git', ['commit', '-q', '-a', '-m', 'Old'], { cwd: t.worktree, env, stdio: 'pipe' });
    const branchTip = t.git('for-each-ref', '--format=%(objectname)', 'refs/heads/coding/b452i');
    assert.equal(branchTip, t.start);
    await detachJobHeadAsync(t.worktree);
    t.healthy();
    assert.match(t.inJob('status', '--porcelain'), /M index\.ts/);
    assert.equal(existsSync(env.GIT_OBJECT_DIRECTORY), false);
  });
});

// The joins of #1661 (B-376, B-392) with main's B-389 and B-312: each across both sides, in a real repository.
describe("B-376 joins: the shared-config check, the job's commits and the PR cleanup together", () => {
  const commitInJob = (worktreePath: string) => {
    const env = { ...process.env, ...jobGitEnv(worktreePath) };
    writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 2;\n');
    execFileSync('git', ['add', 'index.ts'], { cwd: worktreePath, env });
    execFileSync('git', ['commit', '-q', '-m', 'Change'], { cwd: worktreePath, env });
  };

  it('a failed run that changed the config: its commits are taken, the config is put back by rename, config error first', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const before = readFileSync(config, 'utf8');
    let inode = 0;
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'join-a', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        commitInJob(worktreePath);
        // Written in place, as an unsandboxed agent can: the same file, so a rename shows as a new inode.
        writeFileSync(config, `${before}[core]\n\tfsmonitor = /nowhere/planted\n`);
        inode = statSync(config).ino;
        throw new Error('agent broke');
      },
    );
    const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
    assert.equal(result.status, 'failed');
    assert.match(result.testResult.summary, /^The job changed the repository's shared Git config/);
    assert.equal(readFileSync(config, 'utf8'), before, 'the config is as it was');
    assert.notEqual(statSync(config).ino, inode, 'put back by renaming a new file, not written in place');
    assert.equal(git('log', '-1', '--format=%s', 'coding/join-a'), 'Change', "the failed run's commit is taken");
  });

  it('a failed run that changed the config and whose commits NERV refuses: the config error comes first', async () => {
    const repoPath = makeRepo();
    const config = join(repoPath, '.git', 'config');
    const before = readFileSync(config, 'utf8');
    const result = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'join-a2', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(config, `${before}[core]\n\tfsmonitor = /nowhere/planted\n`);
        symlinkSync('/etc', join(jobGitEnv(worktreePath).GIT_OBJECT_DIRECTORY!, 'ab'));
        throw new Error('agent broke');
      },
    );
    assert.equal(result.status, 'failed');
    assert.match(result.testResult.summary, /^The job changed the repository's shared Git config.*; .*object folder/s);
    assert.equal(readFileSync(config, 'utf8'), before);
  });

  it(
    'a .git/config the job replaced with a link is replaced, never written through',
    { skip: process.platform === 'win32' },
    async () => {
      const repoPath = makeRepo();
      const config = join(repoPath, '.git', 'config');
      const before = readFileSync(config, 'utf8');
      const target = join(repoPath, '..', 'elsewhere.txt');
      writeFileSync(target, 'not the config\n');
      const result = await runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'join-b', prompt: 'Change' },
        [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
        async () => {
          rmSync(config);
          symlinkSync(target, config);
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        },
      );
      assert.equal(result.status, 'failed');
      assert.match(result.testResult.summary, /shared Git config/);
      assert.equal(readFileSync(target, 'utf8'), 'not the config\n', 'the link target is untouched');
      assert.equal(lstatSync(config).isSymbolicLink(), false, 'the link is gone');
      assert.equal(readFileSync(config, 'utf8'), before);
    },
  );

  it('B-312 cleanup runs from the repository checkout: the branch is deleted even with the job worktree gone', async () => {
    const { repoPath, remotePath } = makeRepoWithBareRemote();
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'join-d', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        commitInJob(worktreePath);
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    const onRemote = () =>
      execFileSync('git', ['-C', remotePath, 'branch', '--list', job.branch], { encoding: 'utf8' }).trim() !== '';
    assert.throws(
      () =>
        pushBranchAndOpenPr(
          {
            worktreePath: job.worktreePath,
            branch: job.branch,
            baseBranch: 'main',
            title: 'Change',
            head: branchTip(job.worktreePath, job.branch),
          },
          () => {
            assert.equal(onRemote(), true, 'pushed before the opener ran');
            // A job worktree NERV cannot run git in: the cleanup must not need it.
            rmSync(job.worktreePath, { recursive: true, force: true });
            throw new Error('invented opener failure');
          },
        ),
      /invented opener failure/,
    );
    assert.equal(onRemote(), false, 'the pushed branch is gone from the remote');
  });
});

describe('B-412-T01 jobBranchCommits reads the head once', () => {
  // The PATH git is a sh script, so it does not run on Windows (as the hook and gh tests above).
  it(
    'describes one commit even when the branch moves between its git calls',
    { skip: process.platform === 'win32' },
    async () => {
      const repoPath = makeRepo();
      const run = (...args: string[]) =>
        execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
      run('checkout', '-q', '-b', 'job');
      writeFileSync(join(repoPath, 'first.txt'), 'one\n', 'utf8');
      run('add', '.');
      run('commit', '-q', '-m', 'first change');
      const approved = run('rev-parse', 'HEAD');
      writeFileSync(join(repoPath, 'second.txt'), 'two\n', 'utf8');
      run('add', '.');
      run('commit', '-q', '-m', 'second change');
      const newer = run('rev-parse', 'HEAD');
      run('update-ref', 'refs/heads/job', approved);
      run('checkout', '-q', 'main');
      // A git on PATH that moves the branch to a newer commit right after the first diff it runs, as a job could.
      const bin = join(repoPath, '..', 'bin');
      mkdirSync(bin);
      const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const mark = join(repoPath, '..', 'moved');
      writeFileSync(
        join(bin, 'git'),
        `#!/bin/sh\n"${realGit}" "$@"; s=$?\ncase " $* " in *" diff "*) if [ ! -e "${mark}" ]; then : > "${mark}"; "${realGit}" -C "${repoPath}" update-ref refs/heads/job ${newer}; fi;; esac\nexit $s\n`,
        'utf8',
      );
      chmodSync(join(bin, 'git'), 0o755);
      const saved = process.env.PATH;
      process.env.PATH = `${bin}:${saved ?? ''}`;
      let commits;
      try {
        commits = await jobBranchCommits({ id: 'sample', localPath: repoPath, defaultBranch: 'main' }, 'job');
      } finally {
        process.env.PATH = saved;
      }
      assert.equal(existsSync(mark), true);
      assert.equal(commits.head, approved);
      assert.equal(commits.count, 1);
      assert.equal(commits.tip, 'first change');
      assert.match(commits.stat, /first\.txt/);
      assert.doesNotMatch(commits.stat, /second\.txt/);
    },
  );
});

// B-412-T02: the head check took only 40-character SHA-1 IDs, so a SHA-256 repository could never push.
describe('B-412-T02 the push head check accepts SHA-1 and SHA-256 commit IDs', () => {
  const pushFrom = (format: 'sha1' | 'sha256') => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-coding-job-'));
    dirs.push(root);
    const remotePath = join(root, 'remote.git');
    const repoPath = join(root, 'repo');
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '--bare', `--object-format=${format}`, remotePath);
    git('init', '-q', '-b', 'main', `--object-format=${format}`, repoPath);
    git('-C', repoPath, 'config', 'user.email', 'test@example.invalid');
    git('-C', repoPath, 'config', 'user.name', 'Test');
    git('-C', repoPath, 'remote', 'add', 'origin', remotePath);
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'init');
    git('-C', repoPath, 'checkout', '-q', '-b', 'job');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    // B-376: outside the coding-job layout the push names its repository.
    const request = { worktreePath: repoPath, repoPath, branch: 'job', baseBranch: 'main', title: 'Job', head };
    return { head, request, remoteHead: () => git('-C', remotePath, 'rev-parse', 'refs/heads/job') };
  };

  for (const [format, length] of [
    ['sha1', 40],
    ['sha256', 64],
  ] as const) {
    it(`pushes a ${length}-character ${format} head`, () => {
      const { head, request, remoteHead } = pushFrom(format);
      assert.equal(head.length, length);
      const pushed = pushBranchAndOpenPr(request, () => 'https://example.invalid/pull/2');
      assert.equal(pushed.head, head);
      assert.equal(remoteHead(), head);
    });
  }

  it('refuses another length with a message naming both formats', () => {
    const { request } = pushFrom('sha1');
    assert.throws(
      () => pushBranchAndOpenPr({ ...request, head: 'a'.repeat(50) }, () => 'https://example.invalid/pull/3'),
      /40-character SHA-1 or 64-character SHA-256/,
    );
  });
});

// B-467-T04: a queue job's PR failed check:pr-record, because no record named the PR NERV had just opened.
describe('B-467-T04 NERV names the PR it opens in the implemented step it carries', () => {
  const setup = (task: Record<string, unknown>) => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-coding-job-'));
    dirs.push(root);
    const remotePath = join(root, 'remote.git');
    const repoPath = join(root, 'repo');
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '--bare', remotePath);
    git('init', '-q', '-b', 'main', repoPath);
    git('-C', repoPath, 'config', 'user.email', 'test@example.invalid');
    git('-C', repoPath, 'config', 'user.name', 'Test');
    git('-C', repoPath, 'remote', 'add', 'origin', remotePath);
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'init');
    git('-C', repoPath, 'checkout', '-q', '-b', 'job');
    mkdirSync(join(repoPath, 'docs/work/tasks'), { recursive: true });
    writeFileSync(join(repoPath, 'docs/work/tasks/B-900-T01.json'), JSON.stringify(task, null, 2) + '\n', 'utf8');
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'implement B-900-T01');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    const request = { worktreePath: repoPath, repoPath, branch: 'job', baseBranch: 'main', title: 'Job', head };
    const onRemote = () =>
      JSON.parse(git('-C', remotePath, 'show', 'refs/heads/job:docs/work/tasks/B-900-T01.json')) as {
        prs?: { pr: number }[];
      };
    return { git, repoPath, remotePath, head, request, onRemote };
  };

  it('pushes a follow-up commit that lists the PR in the step before the checks run', () => {
    const { git, repoPath, remotePath, head, request, onRemote } = setup({ id: 'B-900-T01', status: 'implemented' });
    const pushed = pushBranchAndOpenPr(request, () => 'https://github.com/voidbrain/nerv/pull/55');
    assert.equal(pushed.head, head);
    assert.deepEqual(
      onRemote().prs?.map((p) => p.pr),
      [55],
    );
    const tip = git('-C', remotePath, 'rev-parse', 'refs/heads/job');
    assert.equal(git('-C', remotePath, 'rev-parse', `${tip}^`), head);
    // F-191-T11: the PR's head is now NERV's own commit; automatic landing binds to it.
    assert.equal(pushed.namedHead, tip);
    assert.equal(git('-C', repoPath, 'rev-parse', 'refs/heads/job'), tip);
    assert.equal(git('-C', repoPath, 'status', '--porcelain'), '');
  });

  it('leaves a step that is not implemented, or already names the PR, as it is', () => {
    const planned = setup({ id: 'B-900-T01', status: 'planned' });
    pushBranchAndOpenPr(planned.request, () => 'https://github.com/voidbrain/nerv/pull/56');
    assert.equal(planned.git('-C', planned.remotePath, 'rev-parse', 'refs/heads/job'), planned.head);
    const named = setup({ id: 'B-900-T01', status: 'implemented', prs: [{ pr: 57, note: 'recorded' }] });
    pushBranchAndOpenPr(named.request, () => 'https://github.com/voidbrain/nerv/pull/57');
    assert.equal(named.git('-C', named.remotePath, 'rev-parse', 'refs/heads/job'), named.head);
  });

  it('opens the PR anyway when its number cannot be read from the URL', () => {
    const { remotePath, head, request, git } = setup({ id: 'B-900-T01', status: 'implemented' });
    const pushed = pushBranchAndOpenPr(request, () => 'https://example.invalid/somewhere');
    assert.equal(pushed.head, head);
    assert.equal(git('-C', remotePath, 'rev-parse', 'refs/heads/job'), head);
  });
});

// B-467-T04 review: the PR is named in the job's own step (from its branch) even when the job left the step alone, and
// the job worktree, detached at the approved commit, moves to NERV's commit with its files.
describe("B-467-T04 NERV names the PR in the job's own step and moves the job worktree", () => {
  it('names the PR in a planned step the job did not change, and leaves the job worktree clean at the new tip', async () => {
    const { repoPath, remotePath } = makeRepoWithBareRemote();
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    mkdirSync(join(repoPath, 'docs/work/tasks'), { recursive: true });
    const other = { id: 'B-900-T02', status: 'implemented' };
    writeFileSync(
      join(repoPath, 'docs/work/tasks/B-900-T01.json'),
      JSON.stringify({ id: 'B-900-T01', status: 'planned' }),
    );
    writeFileSync(join(repoPath, 'docs/work/tasks/B-900-T02.json'), JSON.stringify(other));
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'steps');
    git('-C', repoPath, 'push', '-q', 'origin', 'main');
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b-900-t01-0123abcd', prompt: 'Change' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (wt) => {
        writeFileSync(join(wt, 'index.ts'), 'export const value = 2;\n');
        writeFileSync(join(wt, 'docs/work/tasks/B-900-T02.json'), JSON.stringify({ ...other, title: 'x' }));
        git('-C', wt, 'add', '.');
        git('-C', wt, 'commit', '-q', '-m', 'change');
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    const head = headOf(job.worktreePath);
    const request = { worktreePath: job.worktreePath, branch: job.branch, baseBranch: 'main', title: 'Job', head };
    pushBranchAndOpenPr(request, () => 'https://github.com/voidbrain/nerv/pull/58');
    const at = (file: string) =>
      JSON.parse(git('-C', remotePath, 'show', `refs/heads/${job.branch}:docs/work/tasks/${file}`)) as {
        prs?: { pr: number }[];
      };
    assert.deepEqual(
      at('B-900-T01.json').prs?.map((p) => p.pr),
      [58],
    );
    assert.equal(at('B-900-T02.json').prs, undefined, 'another implemented step is not named');
    const tip = git('-C', remotePath, 'rev-parse', `refs/heads/${job.branch}`);
    assert.equal(git('-C', remotePath, 'rev-parse', `${tip}^`), head);
    assert.equal(headOf(job.worktreePath), tip);
    assert.equal(git('-C', job.worktreePath, 'status', '--porcelain'), '');
  });
});

// B-464-T02: the owner-check step a job left (B-464-T01) lists the PR in the same commit as the job's own step.
describe("B-464-T02 NERV names the PR in the owner-check step the job left, with the job's own step", () => {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
  const branch = 'coding/b-900-t01-0123abcd';
  const setup = (check: Record<string, unknown>) => {
    const { repoPath, remotePath } = makeRepoWithBareRemote();
    git('-C', repoPath, 'checkout', '-q', '-b', branch);
    mkdirSync(join(repoPath, 'docs/work/tasks'), { recursive: true });
    const tasks = {
      'B-900-T01': { id: 'B-900-T01', status: 'implemented' },
      'B-900-T02': { id: 'B-900-T02', status: 'planned', category: 'owner-check', dependsOn: ['B-900-T01'], ...check },
      'B-900-T03': { id: 'B-900-T03', status: 'planned', category: 'owner-check', dependsOn: ['B-900-T09'] },
    };
    for (const [id, task] of Object.entries(tasks))
      writeFileSync(join(repoPath, `docs/work/tasks/${id}.json`), JSON.stringify(task));
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'implement B-900-T01');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    const request = { worktreePath: repoPath, repoPath, branch, baseBranch: 'main', title: 'Job', head };
    const prsOf = (id: string) =>
      (
        JSON.parse(git('-C', remotePath, 'show', `refs/heads/${branch}:docs/work/tasks/${id}.json`)) as {
          prs?: { pr: number }[];
        }
      ).prs?.map((p) => p.pr);
    return { remotePath, head, request, prsOf };
  };

  it("lists the PR in the job's step and in the owner-check step waiting on it, in one commit", () => {
    const { remotePath, head, request, prsOf } = setup({});
    pushBranchAndOpenPr(request, () => 'https://github.com/voidbrain/nerv/pull/62');
    assert.deepEqual(prsOf('B-900-T01'), [62]);
    assert.deepEqual(prsOf('B-900-T02'), [62]);
    assert.equal(prsOf('B-900-T03'), undefined, 'an owner-check step waiting on another step is not named');
    const tip = git('-C', remotePath, 'rev-parse', `refs/heads/${branch}`);
    assert.equal(git('-C', remotePath, 'rev-parse', `${tip}^`), head, 'one commit on the approved one');
  });

  it('names the owner-check step that does not name the PR yet, when the job step already does', () => {
    const { head, request, prsOf, remotePath } = setup({});
    git('-C', request.repoPath, 'checkout', '-q', branch);
    const file = join(request.repoPath, 'docs/work/tasks/B-900-T01.json');
    writeFileSync(file, JSON.stringify({ id: 'B-900-T01', status: 'implemented', prs: [{ pr: 63, note: 'x' }] }));
    git('-C', request.repoPath, 'commit', '-q', '-am', 'name it');
    const next = git('-C', request.repoPath, 'rev-parse', 'HEAD');
    pushBranchAndOpenPr({ ...request, head: next }, () => 'https://github.com/voidbrain/nerv/pull/63');
    assert.deepEqual(prsOf('B-900-T02'), [63]);
    assert.equal(git('-C', remotePath, 'rev-parse', `refs/heads/${branch}^`), next);
    assert.notEqual(head, next);
  });
});

// B-438-T02: #2215's naming push failed once ('LibreSSL SSL_connect: SSL_ERROR_SYSCALL'), was logged and never tried
// again, so check:pr-record failed until a hand edit. Requirement changed in review of #2225: the approval tries the
// naming once, with no waits (no retries held on the event loop); a naming that fails comes back with the PR, and the
// PR poller's asynchronous try is the only retry.
describe('B-438-T02 NERV retries naming the PR after a failed push', () => {
  const SSL = "fatal: unable to access 'https://example.invalid/': LibreSSL SSL_connect: SSL_ERROR_SYSCALL";
  // The remote refuses the pushes numbered in `fail` (1 is the approved head's push) with `message`.
  const remoteFails = (remotePath: string, fail: number[], message: string) => {
    writeFileSync(
      join(remotePath, 'hooks', 'pre-receive'),
      `#!/bin/sh\nn=$(cat pushes 2>/dev/null || echo 0)\nn=$((n+1))\necho $n > pushes\n` +
        `case " ${fail.join(' ')} " in *" $n "*) echo "${message}" >&2; exit 1;; esac\nexit 0\n`,
      { mode: 0o755 },
    );
    return () => Number(readFileSync(join(remotePath, 'pushes'), 'utf8').trim());
  };
  const setup = (fail: number[], message: string) => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    git('-C', repoPath, 'checkout', '-q', '-b', 'coding/b-900-t01-0123abcd');
    mkdirSync(join(repoPath, 'docs/work/tasks'), { recursive: true });
    writeFileSync(
      join(repoPath, 'docs/work/tasks/B-900-T01.json'),
      JSON.stringify({ id: 'B-900-T01', status: 'implemented' }),
    );
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'implement B-900-T01');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    const branch = 'coding/b-900-t01-0123abcd';
    const pushes = remoteFails(remotePath, fail, message);
    const named = () =>
      (
        JSON.parse(git('-C', remotePath, 'show', `refs/heads/${branch}:docs/work/tasks/B-900-T01.json`)) as {
          prs?: { pr: number }[];
        }
      ).prs?.map((p) => p.pr);
    const request = { worktreePath: repoPath, repoPath, branch, baseBranch: 'main', title: 'Job', head };
    return { root, git, repoPath, remotePath, head, branch, request, pushes, named };
  };
  const url = 'https://github.com/example/sample/pull/61';

  it('tries the naming once at approval with no wait, returns the PR unnamed, and the poller try names it', async () => {
    const { request, remotePath, git, head, branch, named, pushes } = setup([2], SSL);
    const pushed = pushBranchAndOpenPr(request, () => url);
    assert.equal(pushed.prUrl, url, 'the PR stays open');
    assert.equal(pushes(), 2, 'one naming push, no retry in line');
    assert.equal(git('-C', remotePath, 'rev-parse', `refs/heads/${branch}`), head);
    assert.match(pushed.unnamed?.error ?? '', /SSL_ERROR_SYSCALL/);
    assert.equal(pushed.unnamed?.naming.prUrl, url);
    assert.equal(pushed.unnamed?.naming.head, head);
    await nameOpenedPrAsync(pushed.unnamed!.naming);
    assert.deepEqual(named(), [61]);
    const tip = git('-C', remotePath, 'rev-parse', `refs/heads/${branch}`);
    assert.equal(git('-C', remotePath, 'rev-parse', `${tip}^`), head);
  });

  it('returns the PR unnamed when the remote refuses the naming push', () => {
    const { request, pushes } = setup([2], 'refused by policy');
    const pushed = pushBranchAndOpenPr(request, () => url);
    assert.equal(pushes(), 2);
    assert.match(pushed.unnamed?.error ?? '', /refused by policy/);
  });

  it('a naming push that reached the remote but reported a failure is up to date on the next try: same commit', async () => {
    const { request, remotePath, repoPath, git, head, branch, named } = setup([], '');
    const pushed = pushBranchAndOpenPr(request, () => url);
    const first = git('-C', remotePath, 'rev-parse', `refs/heads/${branch}`);
    // As if the push had failed after the remote took it: the local branch never moved.
    git('-C', repoPath, 'reset', '-q', '--hard', head);
    const again = await nameOpenedPrAsync({ ...request, remote: 'origin', prUrl: pushed.prUrl, repoPath });
    assert.equal(again, first, 'the same SHA');
    assert.equal(git('-C', remotePath, 'rev-parse', `refs/heads/${branch}`), first);
    assert.equal(git('-C', remotePath, 'rev-list', '--count', `${head}..${first}`), '1', 'no second naming commit');
    assert.equal(git('-C', repoPath, 'rev-parse', `refs/heads/${branch}`), first);
    assert.deepEqual(named(), [61]);
  });

  it('counts only network failures as worth another try', () => {
    const table: [string, boolean][] = [
      [SSL, true],
      ["fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com", true],
      ['fatal: unable to access: Recv failure: Connection reset by peer', true],
      ['error: RPC failed; curl 92 HTTP/2 stream 0 was not closed cleanly\nfatal: early EOF', true],
      ["fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 403", false],
      ["fatal: unable to access 'https://github.com/x/y.git/': The requested URL returned error: 401", false],
      ['git push did not finish within 120 s; NERV stopped it.', false],
      ['Command failed: git push origin abc:refs/heads/x (timed out)', false],
      [' ! [rejected]        x -> x (non-fast-forward)', false],
    ];
    for (const [message, want] of table) assert.equal(transientPushError(message), want, message);
  });

  it('through the approved card: an unnamed PR is kept for the PR poller, with no notice yet', async () => {
    const { root, remotePath } = makeRepoWithBareRemote();
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b-900-t01-0123abcd', prompt: 'Change' },
      [{ id: 'sample', localPath: join(root, 'sample-repo'), defaultBranch: 'main' }],
      async (wt) => {
        mkdirSync(join(wt, 'docs/work/tasks'), { recursive: true });
        writeFileSync(
          join(wt, 'docs/work/tasks/B-900-T01.json'),
          JSON.stringify({ id: 'B-900-T01', status: 'implemented' }),
        );
        git('-C', wt, 'add', '.');
        git('-C', wt, 'commit', '-q', '-m', 'change');
        return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
      },
    );
    remoteFails(remotePath, [2], 'refused by policy');
    const store = new Store(join(root, 'nerv.db'));
    try {
      store.codingPrOpener = () => url;
      const sortie = store.ledger.openSortie('owner', 'Push', 'trusted');
      const proposal = store.runAction(sortie, {
        tool: 'coding.push_pr',
        stage: 'production',
        args: {
          worktreePath: job.worktreePath,
          branch: job.branch,
          baseBranch: 'main',
          title: 'Change',
          diffSummary: job.diffSummary,
          head: headOf(job.worktreePath),
        },
      });
      const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
      assert.equal(decided.decision, 'approve');
      assert.deepEqual(
        store.prThreads.unnamed().map((n) => [n.subject, n.naming.branch]),
        [['example/sample#61', job.branch]],
      );
      const notices = store.db.prepare("SELECT message FROM deliveries WHERE kind='coding_job'").all() as {
        message: string;
      }[];
      assert.deepEqual(notices, [], 'F-249: the owner hears of it only if the poller gives up');
    } finally {
      store.close();
    }
  });
});

// B-412-T04: a coding.push_pr card made before F-191-T19 carries no head; approving it failed with
// "Argument head must be a string." instead of saying what to do.
describe('B-412-T04 a push card from before commit binding says so in plain words', () => {
  it('pushes nothing and asks for a new PR card from the job view', async () => {
    const { root, repoPath, remotePath } = makeRepoWithBareRemote();
    const job = await runCodingJobInWorktree(
      { repoId: 'sample', jobId: 'b412d', prompt: 'Bump value' },
      [{ id: 'sample', localPath: repoPath, defaultBranch: 'main' }],
      async (worktreePath) => {
        writeFileSync(join(worktreePath, 'index.ts'), 'export const value = 8;\n', 'utf8');
        execFileSync('git', ['-C', worktreePath, 'add', '.'], { stdio: 'pipe' });
        execFileSync('git', ['-C', worktreePath, 'commit', '-m', 'bump value'], { stdio: 'pipe' });
        return { testPassed: true, testSummary: '1/1 passed', tokens: 1, costUsd: 0 };
      },
    );
    const store = new Store(join(root, 'nerv.db'));
    let opened = false;
    store.codingPrOpener = () => {
      opened = true;
      return 'https://example.invalid/org/repo/pull/7';
    };
    try {
      const sortie = store.ledger.openSortie('owner', 'Push coding job', 'trusted');
      const proposal = store.runAction(sortie, {
        tool: 'coding.push_pr',
        stage: 'production',
        args: {
          worktreePath: job.worktreePath,
          branch: job.branch,
          baseBranch: 'main',
          title: 'Bump value',
          diffSummary: job.diffSummary,
        },
      });
      const decided = store.decide(proposal.approvalId!, 'approve', 'owner');
      assert.equal(decided.error, 'This card predates commit binding; open a new PR card from the job view.');
    } finally {
      store.close();
    }
    assert.equal(opened, false);
    assert.equal(
      execFileSync('git', ['ls-remote', '--heads', remotePath, job.branch], { encoding: 'utf8' }).trim(),
      '',
    );
  });
});

// F-191-T09: Send to an agent pushes its resolution onto the open PR's own branch.
describe('F-191-T09 coding.push_pr onto an existing PR branch', () => {
  const PR = 'https://github.com/voidbrain/nerv/pull/90';
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-coding-job-'));
    dirs.push(root);
    const remotePath = join(root, 'remote.git');
    const repoPath = join(root, 'repo');
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '--bare', '-b', 'main', remotePath);
    git('init', '-q', '-b', 'main', repoPath);
    git('-C', repoPath, 'config', 'user.email', 'test@example.invalid');
    git('-C', repoPath, 'config', 'user.name', 'Test');
    git('-C', repoPath, 'remote', 'add', 'origin', remotePath);
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n', 'utf8');
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'init');
    git('-C', repoPath, 'push', '-q', 'origin', 'main');
    git('-C', repoPath, 'checkout', '-q', '-b', 'feature');
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 2;\n', 'utf8');
    git('-C', repoPath, 'commit', '-q', '-am', 'feature work');
    git('-C', repoPath, 'push', '-q', 'origin', 'feature');
    const first = git('-C', repoPath, 'rev-parse', 'HEAD');
    return { git, repoPath, remotePath, first };
  };
  const requestOf = (repoPath: string, head: string, branch = 'feature') => ({
    worktreePath: repoPath,
    repoPath,
    branch,
    baseBranch: 'main',
    title: 'Resolve the conflict',
    head,
    existingPrUrl: PR,
  });
  /** GitHub's answer for the PR, instead of gh. */
  const answer =
    (head: string, more: Record<string, unknown> = {}) =>
    () =>
      JSON.stringify({
        ...{ url: PR, state: 'OPEN', isDraft: false, isCrossRepository: false },
        ...{
          headRefName: 'feature',
          headRefOid: head,
          baseRefName: 'main',
          headRepositoryOwner: { login: 'voidbrain' },
        },
        ...more,
      });
  const push = (request: Parameters<typeof pushBranchAndOpenPr>[0], read: () => string) =>
    pushBranchAndOpenPr(request, noOpener, undefined, read);
  const noOpener = () => {
    throw new Error('no PR may be opened for an existing PR');
  };

  it('pushes a fast-forward onto the PR branch without opening a PR', () => {
    const { git, repoPath, remotePath, first } = setup();
    git('-C', repoPath, 'merge', '-q', '--no-edit', 'main');
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 3;\n', 'utf8');
    git('-C', repoPath, 'commit', '-q', '-am', 'resolve');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    const pushed = push(requestOf(repoPath, head), answer(first));
    assert.equal(pushed.prUrl, PR);
    assert.equal(pushed.head, head);
    assert.equal(git('-C', remotePath, 'rev-parse', 'refs/heads/feature'), head);
  });

  it('never force-pushes: a head that does not contain the remote branch is refused and the remote stays', () => {
    const { git, repoPath, remotePath, first } = setup();
    git('-C', repoPath, 'reset', '-q', '--hard', 'main');
    writeFileSync(join(repoPath, 'other.ts'), 'export const other = 1;\n', 'utf8');
    git('-C', repoPath, 'add', '.');
    git('-C', repoPath, 'commit', '-q', '-m', 'unrelated');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    assert.throws(() => push(requestOf(repoPath, head), answer(first)), /git push/);
    assert.equal(git('-C', remotePath, 'rev-parse', 'refs/heads/feature'), first);
  });

  it('never pushes to the base branch or main', () => {
    const { git, repoPath, remotePath } = setup();
    git('-C', repoPath, 'checkout', '-q', 'main');
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 9;\n', 'utf8');
    git('-C', repoPath, 'commit', '-q', '-am', 'on main');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    assert.throws(() => push(requestOf(repoPath, head, 'main'), answer(head)), /main/);
    assert.notEqual(git('-C', remotePath, 'rev-parse', 'refs/heads/main'), head);
  });

  it('pushes only onto the own branch of the open PR it names, as GitHub says', () => {
    const { git, repoPath, remotePath, first } = setup();
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 3;\n', 'utf8');
    git('-C', repoPath, 'commit', '-q', '-am', 'resolve');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    git('-C', repoPath, 'branch', 'other', first);
    git('-C', repoPath, 'push', '-q', 'origin', 'other');
    git('-C', repoPath, 'branch', '-f', 'other', head);
    git('-C', repoPath, 'branch', 'new', head);
    const refused = (read: () => string, why: RegExp, branch?: string) => {
      const before = git('-C', remotePath, 'for-each-ref');
      assert.throws(() => push(requestOf(repoPath, head, branch), read), why);
      assert.equal(git('-C', remotePath, 'for-each-ref'), before);
    };
    refused(answer(first), /not the pull request of other/, 'other');
    refused(answer(first, { headRefName: 'new' }), /another head/, 'new');
    refused(answer(first, { url: `${PR}1` }), /not the pull request GitHub/);
    for (const state of ['MERGED', 'CLOSED']) refused(answer(first, { state }), /not open/);
    refused(answer(first, { isDraft: true }), /draft/);
    refused(answer(first, { isCrossRepository: true }), /own branch/);
    refused(answer(first, { headRepositoryOwner: { login: 'invented' } }), /own branch/);
    refused(answer(first, { baseRefName: 'release' }), /does not go to main/);
    refused(answer(head), /another head/);
    refused(() => '', /could not be checked/);
    refused(() => {
      throw new Error('gh: not logged in');
    }, /not logged in/);
    git('-C', remotePath, 'symbolic-ref', 'HEAD', 'refs/heads/feature');
    refused(answer(first), /default branch/);
  });

  it('asks gh for the PR by its URL', { skip: process.platform === 'win32' }, () => {
    const { git, repoPath, remotePath, first } = setup();
    writeFileSync(join(repoPath, 'index.ts'), 'export const value = 3;\n', 'utf8');
    git('-C', repoPath, 'commit', '-q', '-am', 'resolve');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    const bin = join(repoPath, '..', 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ "$1 $2 $3" = "pr view ${PR}" ] && echo '${answer(first)()}'\n`);
    chmodSync(join(bin, 'gh'), 0o755);
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved}`;
    try {
      pushBranchAndOpenPr(requestOf(repoPath, head), noOpener);
    } finally {
      process.env.PATH = saved;
    }
    assert.equal(git('-C', remotePath, 'rev-parse', 'refs/heads/feature'), head);
  });

  it('keeps the PR branch on the remote when the push fails', () => {
    const { git, repoPath, remotePath, first } = setup();
    git('-C', repoPath, 'reset', '-q', '--hard', 'main');
    const head = git('-C', repoPath, 'rev-parse', 'HEAD');
    assert.throws(() => push(requestOf(repoPath, head), answer(first)), /git push/);
    assert.equal(git('-C', remotePath, 'rev-parse', 'refs/heads/feature'), first);
  });
});
