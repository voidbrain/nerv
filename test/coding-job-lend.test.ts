import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';
import { lendJobGitFolder } from '../src/coding-job.ts';

const dirs: string[] = [];
// A job's own GIT_* variables must not steer the repository this test builds.
const saved = Object.entries(process.env).filter(([k]) => k.startsWith('GIT_'));
for (const [k] of saved) delete process.env[k];
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

describe('B-493-T05: giveBack never follows an entry swapped for a link after its check', () => {
  it('copies nothing from a loose object swapped for a link between the check and the read', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b493t05-')));
    dirs.push(root);
    const repo = join(root, 'sample');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, 'config', 'user.email', 't@example.invalid');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'a');
    const worktree = join(root, 'sample.worktrees', 'job-b493t05');
    git(repo, 'worktree', 'add', '-q', '-b', 'coding/b493t05', worktree);
    const admin = join(repo, '.git', 'worktrees', 'job-b493t05');

    const secret = join(root, 'secret.txt');
    writeFileSync(secret, 'invented secret of another repository\n');
    const { gitDir, giveBack } = lendJobGitFolder(worktree);
    const name = 'c'.repeat(38);
    mkdirSync(join(gitDir, 'objects', 'ab'), { recursive: true });
    const entry = join(gitDir, 'objects', 'ab', name);
    writeFileSync(entry, 'plain object bytes\n');

    // The job's leftover process swaps the entry for a link right after NERV's check of it.
    const lstat = fs.lstatSync;
    let swapped = false;
    mock.method(fs, 'lstatSync', (...args: Parameters<typeof lstat>) => {
      const result = (lstat as (...a: unknown[]) => unknown)(...args);
      if (args[0] === entry && !swapped) {
        swapped = true;
        rmSync(entry);
        symlinkSync(secret, entry);
      }
      return result;
    });
    syncBuiltinESMExports();
    try {
      giveBack();
    } catch {
      /* refusing the run is fine */
    }
    assert.ok(swapped, 'the race was not staged');
    mock.restoreAll();
    syncBuiltinESMExports();

    const copied = join(admin, 'objects', 'ab', name);
    const text = (() => {
      try {
        return readFileSync(copied, 'utf8');
      } catch {
        return '';
      }
    })();
    assert.ok(!text.includes('invented secret'), 'the linked file was copied into the repository');
  });
});
