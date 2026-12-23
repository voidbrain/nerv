// B-501-T01: the worktree sweep (tools/worktree-sweep.mjs, the Harness's) on NERV's own coding jobs: run by
// runCodingJobInWorktree, in the tables QueueGrants and EvaJobs make. A landed job's worktree is removed; one that may
// still resume, never committed, is dirty or in use stays. Invented repository and jobs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { jobGitEnv } from '../src/job-commands.ts';
import { QueueGrants } from '../src/queue-grants.ts';
// @ts-expect-error a plain ES module tool without types
import { sweep } from '../tools/worktree-sweep.mjs';

it('.harness.json names the database NERV keeps its jobs in', () => {
  const { worktreeSweep } = JSON.parse(readFileSync('.harness.json', 'utf8'));
  assert.equal(worktreeSweep?.jobsDatabase, '~/.nerv/nerv.sqlite');
});

// Windows has no process list the sweep can read, so it keeps every worktree there.
it(
  'removes the worktree of a landed job and keeps every job that may still resume',
  { skip: process.platform === 'win32' },
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-job-sweep-')));
    try {
      const repo = join(root, 'sample');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(root, 'remote.git')]);
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      git('config', 'user.email', 'test@example.invalid');
      git('config', 'user.name', 'Test');
      writeFileSync(join(repo, 'index.ts'), 'export const value = 1;\n');
      git('add', '.');
      git('commit', '-qm', 'init');
      git('remote', 'add', 'origin', join(root, 'remote.git'));
      git('push', '-q', 'origin', 'main');
      git('fetch', '-q');

      const path = join(root, 'jobs.sqlite');
      const db = new DatabaseSync(path);
      new QueueGrants(db);
      new EvaJobs(db);
      const queued = db.prepare(
        "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(?, 1, 's', ?, 'claude', 'default', ?, 1, ?)",
      );
      const ran = db.prepare(
        "INSERT INTO eva_jobs(id, sortie_id, lock_key, hash, state, started) VALUES(?, 's', ?, 'h', ?, ?)",
      );
      const started = '2030-01-08T10:00:00.000Z';
      const at = (id: string) => join(root, 'sample.worktrees', `job-${id}`);
      const run = async (id: string, commits: boolean) => {
        const result = await runCodingJobInWorktree(
          { repoId: 'sample', jobId: id, prompt: 'Change' },
          [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
          async (worktree) => {
            if (commits) {
              const env = { ...process.env, ...jobGitEnv(worktree) };
              writeFileSync(join(worktree, `${id}.ts`), 'export {};\n');
              execFileSync('git', ['add', '.'], { cwd: worktree, env });
              execFileSync('git', ['commit', '-qm', id], { cwd: worktree, env });
            }
            return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
          },
        );
        assert.equal(result.status, 'completed', result.testResult.summary);
      };
      const jobs: [id: string, commits: boolean, state: string, runState: string][] = [
        ['landed', true, 'ended', 'completed'],
        ['landed-dirty', true, 'ended', 'completed'],
        ['landed-in-use', true, 'ended', 'completed'],
        ['landed-interrupted', true, 'interrupted', 'failed'],
        ['no-commit', false, 'ended', 'completed'],
        ['no-commit-interrupted', false, 'interrupted', 'failed'],
        ['open-pr', true, 'ended', 'completed'],
      ];
      for (const [i, [id, commits, state, runState]] of jobs.entries()) {
        await run(id, commits);
        queued.run(i + 1, id, state, started);
        ran.run(`coding-${id}`, id, runState, started);
        git('push', '-q', 'origin', `coding/${id}`);
        if (id.startsWith('landed')) git('merge', '-q', '--no-ff', '-m', `Merge ${id}`, `coding/${id}`);
      }
      db.close();
      git('push', '-q', 'origin', 'main');
      git('fetch', '-q');
      writeFileSync(join(at('landed-dirty'), 'index.ts'), 'export const value = 3;\n');
      const probe = () => [{ pid: 1, path: at('landed-in-use') }];
      const states = (now: number) => {
        const rows = sweep(repo, { apply: false, now, db: path, probe }) as { path: string; state: string }[];
        return Object.fromEntries(rows.slice(1).map((w) => [w.path.split('/job-')[1], w.state]));
      };
      assert.match(states(Date.now()).landed!, /^active /);
      // Without a HEAD log the sweep cannot tell when the worktree was last used and counts it as active for ever.
      for (const [id] of jobs)
        assert.ok(
          execFileSync('git', ['reflog', 'show', 'HEAD'], { cwd: at(id), encoding: 'utf8' }),
          `${id}: HEAD log`,
        );
      const later = Date.now() + 60 * 60_000;
      assert.deepEqual(states(later), {
        landed: 'merged',
        'landed-dirty': 'uncommitted changes',
        'landed-in-use': 'process 1 uses it',
        'landed-interrupted': 'the job database shows the job active or resuming',
        'no-commit': 'no commits of its own in its logs, the job may resume',
        'no-commit-interrupted': 'the job database shows the job active or resuming',
        'open-pr': 'its commits are not on main',
      });
      sweep(repo, { apply: true, now: later, db: path, probe });
      assert.deepEqual(
        jobs.map(([id]) => id).filter((id) => !existsSync(at(id))),
        ['landed'],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
