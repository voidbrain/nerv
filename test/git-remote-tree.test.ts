import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { pushBranchAndOpenPr } from '../src/coding-job.ts';
import { landedFile, readKnownPackages } from '../src/package-request.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';

// B-474-T01: every git call that reaches a remote stops its whole process tree at its limit, as the push check does
// (B-447-T07). Each family runs against a remote whose transport hangs for 3 s and then leaves a marker: a timeout that
// killed only git left that transport running, so the marker appears. Not asserted on Windows (B-474: unproven there).
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

function hangingRemote(which: 'uploadpack' | 'receivepack') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-remote-tree-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  const origin = join(root, 'origin.git');
  const marker = join(root, 'outlived-git').replace(/\\/g, '/');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'config', `remote.origin.${which}`, `sh -c 'sleep 3; touch "${marker}"'; :`);
  return { repo, marker, head: git(repo, 'rev-parse', 'HEAD').trim() };
}

const outlived = async (marker: string) => {
  await new Promise((r) => setTimeout(r, 4_000));
  return existsSync(marker);
};
const posix = process.platform !== 'win32';

describe('B-474-T01 a remote git call that times out leaves no remote-side process', () => {
  it('package-request: the fetch of another repository', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    const known = readKnownPackages([{ id: 'x', localPath: repo, defaultBranch: 'main' }], 'other', 500);
    assert.equal(known.size, 0, 'a fetch that times out counts nothing');
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });

  it('package-request: the ls-remote of the landed file', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    assert.equal(landedFile(repo, 'main', 'package-lock.json', 500), undefined);
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });

  it('solution-order: the fetch of origin before a proposal', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    const options = { checkout: repo, baseBranch: 'main', gitTimeoutMs: 500 } as unknown as Parameters<
      typeof proposeFromOrigin
    >[0];
    assert.throws(() => proposeFromOrigin(options));
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });

  it('coding-job: the push of the approved branch', { timeout: 15_000, skip: !posix }, async () => {
    const { repo, marker, head } = hangingRemote('receivepack');
    git(repo, 'branch', 'feature', head);
    const request = { worktreePath: repo, repoPath: repo, branch: 'feature', baseBranch: 'main', title: 't', head };
    assert.throws(() => pushBranchAndOpenPr(request, () => 'https://example.invalid/pull/1', 500), /did not finish/);
    assert.equal(await outlived(marker), false, 'the transport was stopped with git');
  });
});
