import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { freshDefaultRef, nameOpenedPrAsync, pushBranchAndOpenPr } from '../src/coding-job.ts';

// B-474-T01: a coding job's calls to a remote stop their whole process tree at the limit, as the push check does
// (B-447-T07); the other callers are in test/remote-git.test.ts. The remote's transport hangs for 3 s and then leaves a
// marker: a timeout that killed only git left it running. Not asserted on Windows (B-474: unproven there).
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

function hangingRemote(program = 'receivepack') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-remote-tree-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  const origin = join(root, 'origin.git');
  const marker = join(root, 'outlived-git').replace(/\\/g, '/');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'config', `remote.origin.${program}`, `sh -c 'sleep 3; touch "${marker}"'; :`);
  return { repo, marker, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

const outlived = async (marker: string) => {
  await new Promise((r) => setTimeout(r, 4_000));
  return existsSync(marker);
};
const posix = process.platform !== 'win32';

describe('B-474-T01 a remote git call that times out leaves no remote-side process', () => {
  it('coding-job: the push of the approved branch', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker, head } = hangingRemote();
    git(repo, 'branch', 'feature', head);
    const request = { worktreePath: repo, repoPath: repo, branch: 'feature', baseBranch: 'main', title: 't', head };
    assert.throws(() => pushBranchAndOpenPr(request, () => 'https://example.invalid/pull/1', 500), /did not finish/);
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });

  it("coding-job: the push that names the PR in its step's record", { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker } = hangingRemote();
    const branch = 'coding/b-900-t01-0123abcd';
    git(repo, 'checkout', '-q', '-b', branch);
    mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
    writeFileSync(join(repo, 'docs/work/tasks/B-900-T01.json'), '{"id":"B-900-T01","status":"implemented"}\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'b');
    const naming = {
      worktreePath: repo,
      repoPath: repo,
      baseBranch: 'main',
      branch,
      remote: 'origin',
      head: git(repo, 'rev-parse', 'HEAD').trim(),
      prUrl: 'https://github.com/example/sample/pull/61',
    };
    await assert.rejects(nameOpenedPrAsync(naming, 500), /did not finish/);
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });

  it('coding-job: the fetch a lane starts from', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    await assert.rejects(freshDefaultRef(repo, 'main', 500));
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });
});
