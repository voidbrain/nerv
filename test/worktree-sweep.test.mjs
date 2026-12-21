// B-501-T01: coding-job worktrees stay on disk after their PR merges (about 300 of them, 19 GB, on 2026-12-21). A job's
// worktree is detached (NERV moves the job branch), which the sweep never removed. Now `worktree-sweep --apply` removes
// a job worktree (`<repo>.worktrees/job-<id>`, branch coding/<id>) whose own commits are all in origin/main when it is
// clean and idle, no process uses it and NERV's database does not show the job active, and keeps a dirty one, one a
// process uses, one whose work is not on main, one NERV still runs and a job-* folder outside `<repo>.worktrees`.
// Review of #2255 changed the requirement: a job counts as merged only with commits of its own (see the test below).
// Invented repository, real git, a temporary database.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { processFiles, sweep } from '../tools/worktree-sweep.mjs';

for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k]; // a job's own git env must not leak in

const run = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// A job as NERV makes it: `worktree add -b coding/<id>`, a commit of its own (when commit), merged into origin/main
// (when merge), and its HEAD pointed at the branch tip.
function job(repo, dir, id, { commit = true, merge = true } = {}) {
  const wt = join(dir, `job-${id}`);
  run(repo, 'worktree', 'add', '-b', `coding/${id}`, wt, 'origin/main');
  if (commit) {
    writeFileSync(join(wt, `${id}.txt`), `${id}\n`);
    run(wt, 'add', `${id}.txt`);
    run(wt, '-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '-m', id);
    run(wt, 'push', 'origin', merge ? `HEAD:main` : `HEAD:refs/heads/coding/${id}`);
  }
  run(wt, 'checkout', '--detach', `coding/${id}`);
  return wt;
}

describe('B-501-T01 the sweep removes merged job worktrees', () => {
  let base, repo, wts, holder, db;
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
    for (const id of ['merged', 'dirty', 'used', 'running', 'done']) job(repo, wts, id);
    run(repo, 'fetch', 'origin');
    job(repo, wts, 'unmerged', { merge: false });
    // A merged job's folder that is not in <repo>.worktrees is not NERV's.
    mkdirSync(join(base, 'elsewhere'));
    job(repo, join(base, 'elsewhere'), 'stray');
    run(repo, 'fetch', 'origin');
    writeFileSync(join(wts, 'job-dirty', 'a.txt'), 'changed\n');
    holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: join(wts, 'job-used') });
    await new Promise((r) => setTimeout(r, 300));
    db = join(base, 'nerv.sqlite');
    const d = new DatabaseSync(db);
    d.exec(`CREATE TABLE queue_jobs(job_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE eva_jobs(id TEXT PRIMARY KEY, state TEXT NOT NULL, started TEXT NOT NULL);
      INSERT INTO queue_jobs VALUES ('running', 'ended'), ('done', 'ended');
      INSERT INTO eva_jobs VALUES ('coding-running', 'completed', '1'), ('coding-running-rab12', 'running', '2'),
        ('coding-done', 'completed', '1');`);
    d.close();
  });
  after(() => {
    holder?.kill();
    rmSync(base, { recursive: true, force: true });
  });
  // lsof and /proc are missing on Windows: the process that holds job-used is named outright there.
  const probe = () =>
    process.platform === 'win32' ? [{ pid: holder.pid, path: join(wts, 'job-used') }] : processFiles();

  it('removes the merged, clean, idle ones and keeps the dirty, used, unmerged, running and stray ones', () => {
    const rows = sweep(repo, { apply: true, idle: 0, db, probe });
    const by = (name) => rows.find((w) => w.path === join(wts, name));
    for (const name of ['job-merged', 'job-done']) {
      assert.equal(by(name)?.action, 'removed', JSON.stringify(by(name)));
      assert.equal(existsSync(join(wts, name)), false);
    }
    for (const name of ['job-dirty', 'job-used', 'job-unmerged', 'job-running']) {
      assert.equal(by(name)?.action, 'kept', name);
      assert.equal(existsSync(join(wts, name)), true, `${name} stays on disk`);
    }
    assert.equal(rows.find((w) => w.path === join(base, 'elsewhere', 'job-stray'))?.action, 'kept');
  });

  it('a dry run removes nothing', () => {
    run(repo, 'fetch', 'origin');
    job(repo, wts, 'dry');
    run(repo, 'fetch', 'origin');
    const rows = sweep(repo, { apply: false, idle: 0, probe });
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
