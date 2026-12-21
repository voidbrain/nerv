// B-501-T01: coding-job worktrees stay on disk after their PR merges (about 300 of them, 19 GB, on 2026-12-21). A job's
// worktree is detached (NERV moves the job branch), which the sweep never removed. Now `worktree-sweep --apply` removes
// a detached job worktree whose HEAD is already in origin/main when it is clean and idle and no process uses it, and
// keeps a dirty one, one a process uses, and one whose work is not on main. Invented repository, real git.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { sweep } from '../tools/worktree-sweep.mjs';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]; // a job's own git env must not leak in

const run = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

describe('B-501-T01 the sweep removes merged job worktrees', () => {
  let base, repo, wts, holder;
  before(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'b501-')));
    const origin = join(base, 'origin.git');
    repo = join(base, 'repo');
    wts = join(base, 'repo.worktrees');
    mkdirSync(wts);
    run(base, 'init', '--bare', '-b', 'main', origin);
    run(base, 'clone', origin, repo);
    run(repo, 'config', 'user.email', 'test@example.invalid');
    run(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    run(repo, 'add', 'a.txt');
    run(repo, 'commit', '-m', 'first');
    run(repo, 'push', 'origin', 'HEAD:main');
    run(repo, 'fetch', 'origin');
    for (const name of ['job-merged', 'job-dirty', 'job-used', 'job-unmerged'])
      run(repo, 'worktree', 'add', '--detach', join(wts, name), 'origin/main');
    writeFileSync(join(wts, 'job-dirty', 'a.txt'), 'changed\n');
    // A job whose commit is pushed to its own branch but not merged into main.
    const open = join(wts, 'job-unmerged');
    run(open, 'config', 'user.email', 'test@example.invalid');
    run(open, 'config', 'user.name', 'Test');
    writeFileSync(join(open, 'b.txt'), 'two\n');
    run(open, 'add', 'b.txt');
    run(open, 'commit', '-m', 'open work');
    run(open, 'push', 'origin', 'HEAD:refs/heads/coding/unmerged');
    holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: join(wts, 'job-used') });
    await new Promise((r) => setTimeout(r, 300));
  });
  after(() => {
    holder?.kill();
    rmSync(base, { recursive: true, force: true });
  });

  it('removes the merged, clean, idle one and keeps the dirty, the used and the unmerged ones', () => {
    const rows = sweep(repo, { apply: true, idle: 0 });
    const by = (name) => rows.find((w) => w.path === join(wts, name));
    assert.equal(by('job-merged')?.action, 'removed', JSON.stringify(by('job-merged')));
    assert.equal(existsSync(join(wts, 'job-merged')), false);
    for (const name of ['job-dirty', 'job-used', 'job-unmerged']) {
      assert.equal(by(name)?.action, 'kept', name);
      assert.equal(existsSync(join(wts, name)), true, `${name} stays on disk`);
    }
  });

  it('a dry run removes nothing', () => {
    run(repo, 'worktree', 'add', '--detach', join(wts, 'job-dry'), 'origin/main');
    const rows = sweep(repo, { apply: false, idle: 0 });
    assert.equal(rows.find((w) => w.path === join(wts, 'job-dry'))?.action, 'would remove');
    assert.equal(existsSync(join(wts, 'job-dry')), true);
  });
});

// Review of #2255: NERV makes a job's worktree with `worktree add -b coding/<id>` and points its HEAD at the branch
// tip before every run. A job that has not committed yet (paused on its usage limit, or waiting on the owner) has its
// tip at the main commit it started from: removing it makes the resume's `worktree add -b` fail, as the branch exists.
describe('B-501-T01 the sweep keeps a job worktree that never committed', () => {
  let base, repo, wts;
  before(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'b501z-')));
    const origin = join(base, 'origin.git');
    repo = join(base, 'repo');
    wts = join(base, 'repo.worktrees');
    mkdirSync(wts);
    run(base, 'init', '--bare', '-b', 'main', origin);
    run(base, 'clone', origin, repo);
    run(repo, 'config', 'user.email', 'test@example.invalid');
    run(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.txt'), 'one\n');
    run(repo, 'add', 'a.txt');
    run(repo, 'commit', '-m', 'first');
    run(repo, 'push', 'origin', 'HEAD:main');
    run(repo, 'fetch', 'origin');
    const zero = join(wts, 'job-zero');
    run(repo, 'worktree', 'add', '-b', 'coding/zero', zero, 'origin/main');
    run(zero, 'checkout', '--detach', 'coding/zero');
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  it('keeps it, so the job can resume', () => {
    const rows = sweep(repo, { apply: true, idle: 0 });
    assert.equal(rows.find((w) => w.path === join(wts, 'job-zero'))?.action, 'kept');
    assert.equal(existsSync(join(wts, 'job-zero')), true);
    assert.equal(run(repo, 'worktree', 'list').includes('job-zero'), true);
  });
});
