import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ApiCreditSpend, createClaudeSdkRunner, type SdkQuery } from '../src/claude-sdk-runner.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
const saved: Record<string, string | undefined> = {};
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const db of dbs.splice(0)) db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

const FAKE_KEY = 'sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKE0000';

describe('B-480: NERV’s own job-end commits carry an identity', () => {
  it('commits the work in progress although git has no identity (user.useConfigOnly, no user.name/email)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-b480-'));
    dirs.push(root);
    const repo = join(root, 'sample');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, 'config', 'user.email', 't@example.invalid');
    git(repo, 'config', 'user.name', 't');
    writeFileSync(join(repo, 'a.txt'), '1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'a');
    // From here on git has no identity to use and may not guess one.
    git(repo, 'config', '--unset', 'user.email');
    git(repo, 'config', '--unset', 'user.name');
    git(repo, 'config', 'user.useConfigOnly', 'true');
    const home = join(root, 'home');
    execFileSync('mkdir', [home]);
    for (const [k, v] of Object.entries({
      HOME: home,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) {
      saved[k] = process.env[k];
      delete process.env[k];
    }

    const db = new DatabaseSync(':memory:');
    dbs.push(db);
    const query: SdkQuery = ({ options }) =>
      (async function* () {
        writeFileSync(join(options.cwd!, 'a.txt'), '2\n');
        yield* [] as never[];
        throw new Error('the SDK failed');
      })();
    const credit = {
      key: () => FAKE_KEY,
      grant: async () => ({
        baseUrl: 'http://127.0.0.1:9',
        token: 'nerv-job-TESTTOKENTESTTOKENTESTTOKEN',
        usage: () => ({ tokens: 1, costUsd: 0.01, cut: false }),
        idle: async () => {},
        revoke: () => {},
      }),
    };
    const jobs = new CodingJobs({
      db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () =>
        createClaudeSdkRunner({
          credit,
          caps: { jobUsd: 1, dayUsd: 5 },
          spend: new ApiCreditSpend(db),
          today: () => '2026-12-20',
          timeoutMs: 30_000,
          query,
        }),
      notify: () => {},
    });
    const { jobId } = jobs.start(
      { repoId: 'sample', agent: 'claude-sdk', prompt: 'Bump a.txt', stepId: 'B-480-T01' },
      's1',
    );
    const res = await jobs.settled(jobId);
    assert.equal(res?.status, 'failed');
    const { branch } = res!;
    assert.equal(git(repo, 'log', '-1', '--format=%s', branch), 'WIP: job failed');
    assert.equal(git(repo, 'show', `${branch}:a.txt`), '2');
    assert.notEqual(git(repo, 'log', '-1', '--format=%an', branch), '');
    assert.notEqual(git(repo, 'log', '-1', '--format=%ce', branch), '');
  });
});
