// B-556: config.json's codingRepos takes an absolute path of the base's own platform, and coding jobs stay on macOS and
// Linux. Neutral invented paths.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createClaudeSdkRunner } from '../src/claude-sdk-runner.ts';
import { isRepoPath, readConfig } from '../src/config.ts';

describe('B-556 a coding repository on a Windows base', () => {
  it('takes an absolute path of its platform, and no relative one', () => {
    for (const path of ['C:\\repos\\alpha', 'C:/repos/alpha', '\\\\server\\repos\\alpha'])
      assert.deepEqual([isRepoPath(path, 'win32'), isRepoPath(path, 'darwin')], [true, false], path);
    for (const path of ['', 'alpha', 'C:alpha', '.\\alpha', '..\\alpha'])
      assert.deepEqual([isRepoPath(path, 'win32'), isRepoPath(path, 'linux')], [false, false], path);
    assert.equal(isRepoPath('/srv/alpha', 'linux'), true);
  });
  it('readConfig takes a folder of this machine', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-repos-path-'));
    after(() => rmSync(home, { recursive: true, force: true }));
    const codingRepos = [{ id: 'alpha', localPath: join(home, 'alpha'), defaultBranch: 'main' }];
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'UTC',
        models: {},
        base: { id: 'NERV-01', name: 'NERV-01' },
        codingRepos,
      }),
    );
    assert.deepEqual(readConfig(home).codingRepos, codingRepos);
  });
  it('still starts no claude-sdk job there, and says so before a worktree is made', async () => {
    const none = () => assert.fail('nothing is asked or spent');
    const options = { credit: { key: none }, spend: { usedOn: none }, today: none } as never;
    const run = createClaudeSdkRunner(
      { ...(options as object), caps: { jobUsd: 1, dayUsd: 5 }, timeoutMs: 1 } as never,
      'win32',
    );
    assert.match(run.refusal!()!, /coding jobs run on macOS and Linux bases, not Windows/);
    await assert.rejects(run('.', 'x', new AbortController().signal), /not Windows/);
  });
});
