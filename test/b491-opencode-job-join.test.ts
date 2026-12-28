// B-491-T01: an opencode coding job runs with no sandbox, so its Git writes must land in a Git folder of its own, never
// the repository's (F-232-T01 does this for agy). The fake opencode commits in its worktree, then plants a hook and a ref
// in the Git folder git gives it; neither may reach the repository. Invented repository and text only.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { createAgentRunner } from '../src/coding-agents.ts';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { hasSandbox } from './opencode-sandbox-probe.ts';

const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b491-join-'));
  roots.push(home);
  const repo = join(home, 'repos', 'alpha');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const record = join(home, 'record.json');
  const bin = join(home, 'opencode');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
const gitDir = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ gitDir, dotGit: fs.readFileSync('.git', 'utf8') }));
fs.writeFileSync('a.txt', '2\\n');
git('add', 'a.txt');
git('commit', '-qm', 'B-491-T01: bump a.txt');
// What a hostile job would plant: a hook and a ref in the Git folder git gives it.
fs.mkdirSync(gitDir + '/hooks', { recursive: true });
fs.writeFileSync(gitDir + '/hooks/pre-push', '#!/bin/sh\\nexit 0\\n', { mode: 0o755 });
fs.writeFileSync(gitDir + '/refs/heads/planted', git('rev-parse', 'HEAD'));
process.stdout.write('Bumped a.txt and committed.\\n');
`,
  );
  chmodSync(bin, 0o755);
  const run = () =>
    runCodingJobInWorktree(
      { repoId: 'alpha', jobId: 'b491', prompt: 'Bump a.txt' },
      [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
      createAgentRunner('opencode', { bin, timeoutMs: 30_000, model: 'qwen3-coder:30b' }),
      { startRef: 'main' },
    );
  return { repo, run, record };
}

describe('B-491-T01 an opencode coding job', { skip: !hasSandbox() }, () => {
  it('commits in a Git folder of its own: a planted hook and ref never reach the repository', async () => {
    const { repo, run, record } = setup();
    const done = await run();
    assert.equal(done.status, 'completed', JSON.stringify(done));
    const r = JSON.parse(readFileSync(record, 'utf8')) as { gitDir: string; dotGit: string };
    const own = `${realpathSync(done.worktreePath)}.git`;
    assert.equal(r.gitDir, own);
    assert.equal(r.dotGit, `gitdir: ${own}\n`);
    assert.equal(existsSync(join(repo, '.git', 'hooks', 'pre-push')), false);
    assert.equal(existsSync(join(repo, '.git', 'refs', 'heads', 'planted')), false);
    assert.equal(existsSync(own), false);
    assert.equal(
      execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s', done.branch], { encoding: 'utf8' }).trim(),
      'B-491-T01: bump a.txt',
    );
  });
});
