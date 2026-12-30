// A repository with a job's worktree, and gh's answer about its PR, for the tests of the job view.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'node:test';
import { codingJobWorktree, type GhRunner } from '../../src/coding-job-view.ts';

export const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });

/** A repository with a job worktree on coding/<jobId> that changed a source file and a Markdown file. */
export function makeJob(jobId = 'job-ab12cd34') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-view-'));
  dirs.push(root);
  const repoPath = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
  git(repoPath, 'config', 'user.email', 'test@example.invalid');
  git(repoPath, 'config', 'user.name', 'Test');
  writeFileSync(join(repoPath, 'index.ts'), 'export const value = 1;\n');
  git(repoPath, 'add', '.');
  git(repoPath, 'commit', '-qm', 'init');
  const worktree = codingJobWorktree(repoPath, jobId);
  mkdirSync(join(root, 'sample.worktrees'), { recursive: true });
  git(repoPath, 'worktree', 'add', '-q', '-b', `coding/${jobId}`, worktree);
  writeFileSync(join(worktree, 'index.ts'), 'export const value = 2;\n');
  mkdirSync(join(worktree, 'docs'));
  writeFileSync(join(worktree, 'docs', 'notes.md'), '# Notes\n\nSee [site](https://example.invalid) **now**.\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'change');
  return { root, repoPath, worktree, jobId };
}

export const fakeGh =
  (calls: string[][]): GhRunner =>
  (args) => {
    calls.push(args);
    return JSON.stringify({
      number: 42,
      state: 'OPEN',
      url: 'https://github.invalid/o/r/pull/42',
      statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
      reviews: [{ author: { login: 'reviewer' }, state: 'COMMENTED', body: 'Looks fine' }],
      comments: [{ author: { login: 'reviewer' }, body: 'One question' }],
    });
  };
