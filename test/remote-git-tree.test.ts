import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { freshDefaultRef, pushBranchAndOpenPr } from '../src/coding-job.ts';
import { landedFile, readKnownPackages } from '../src/package-request.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';
import { remoteGit, remoteGitAsync } from '../src/remote-git.ts';

// B-474-T01: every git call that reaches a remote stops the whole process tree at its limit (#2114 did it for the push
// check only): a timeout that killed just git left the transport (ssh, upload-pack, receive-pack) running. Each family
// points at a remote whose helper answers only after the limit and would then write its marker.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

/** A repository whose `origin` runs `helperKey`'s command: it sleeps past the limit, then touches the marker. */
function hangingRemote(helperKey: 'uploadpack' | 'receivepack') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-remote-tree-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(repo, 'remote', 'add', 'origin', origin);
  const marker = join(root, 'outlived-git').replace(/\\/g, '/');
  git(repo, 'config', `remote.origin.${helperKey}`, `sh -c 'sleep 2; touch "${marker}"'; :`);
  return { repo, marker };
}

const outlived = async (marker: string) => {
  await new Promise((r) => setTimeout(r, 3_000));
  return existsSync(marker);
};

describe('B-474-T01 a remote git call that times out leaves no transport process', { timeout: 20_000 }, () => {
  it('the shared runner, synchronous and asynchronous', async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    assert.throws(() => remoteGit(['ls-remote', 'origin'], { cwd: repo, timeoutMs: 500 }));
    await assert.rejects(remoteGitAsync(['ls-remote', 'origin'], { cwd: repo, timeoutMs: 500 }));
    assert.equal(await outlived(marker), false);
  });

  it('a push to a remote that does not answer', async () => {
    const { repo, marker } = hangingRemote('receivepack');
    git(repo, 'branch', 'feature');
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    const request = { worktreePath: repo, repoPath: repo, branch: 'feature', baseBranch: 'main', title: 't', head };
    assert.throws(() => pushBranchAndOpenPr(request, () => 'https://example.invalid/pr/1', 500), /did not finish/);
    assert.equal(await outlived(marker), false);
  });

  it("a job's fetch of the default branch", async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    await assert.rejects(freshDefaultRef(repo, 'main', 500));
    assert.equal(await outlived(marker), false);
  });

  it("a package request's ls-remote and fetch", async () => {
    const a = hangingRemote('uploadpack');
    assert.equal(landedFile(a.repo, 'main', 'package-lock.json', 500), undefined);
    assert.equal(await outlived(a.marker), false);
    const b = hangingRemote('uploadpack');
    const known = readKnownPackages([{ id: 'other', localPath: b.repo, defaultBranch: 'main' }], 'self', 500);
    assert.ok(known);
    assert.equal(await outlived(b.marker), false);
  });

  it("the solution order's fetch", async () => {
    const { repo, marker } = hangingRemote('uploadpack');
    const options = { checkout: repo, timeoutMs: 500 } as unknown as Parameters<typeof proposeFromOrigin>[0];
    assert.throws(() => proposeFromOrigin(options));
    assert.equal(await outlived(marker), false);
  });

  it('a taskkill that cannot start is handled: the runner still exits at its limit with the timeout status', () => {
    const { repo } = hangingRemote('uploadpack');
    assert.throws(
      () =>
        remoteGit(['ls-remote', 'origin'], { cwd: repo, timeoutMs: 500, platform: 'win32', killer: 'no-such-killer' }),
      (e: { status?: number }) => e.status === 124,
    );
  });
});
