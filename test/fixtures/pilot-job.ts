/** F-193-T19: a repository with one job worktree, as NERV makes it, for what a pilot may run in it. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { detachJobHead } from '../../src/coding-job.ts';

export function pilotJob(files: Record<string, string>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-pilot-job-')));
  const repo = join(base, 'repo');
  const job = join(base, 'repo.worktrees', 'job-x');
  const put = (root: string, path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [path, text] of Object.entries(files)) put(repo, path, text);
  git('add', '-A');
  git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  git('worktree', 'add', '-q', '-b', 'coding/x', job);
  detachJobHead(job);
  mkdirSync(join(job, 'node_modules'));
  return {
    job,
    common: join(repo, '.git'),
    write: (path: string, text: string) => put(job, path, text),
    end: () => rmSync(base, { recursive: true, force: true }),
  };
}
