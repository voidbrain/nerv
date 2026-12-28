// F-174-T08: the commits of a project for its graph, on a small repository made in the test and through the service.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { gitHistory } from '../src/git-history.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { compareFile, compareVersions } from '../src/version-compare.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/**
 * main: start, "main goes on", then the merge of `side`. `work` (worktree `lane`) has a commit of its own, `apart` is a
 * worktree without a branch, and origin/main stands where main began.
 */
function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-history-')));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  let minute = 0;
  const git = (cwd: string, ...args: string[]) => {
    const at = `2031-01-02T10:${String(minute).padStart(2, '0')}:00Z`;
    const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    return execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', encoding: 'utf8', env }).trim();
  };
  const commit = (cwd: string, file: string, subject: string) => {
    minute++;
    writeFileSync(join(cwd, file), `${subject}\n`);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', subject);
    return git(cwd, 'rev-parse', 'HEAD');
  };
  for (const [name, value] of Object.entries({
    'user.email': 'test@example.invalid',
    'user.name': 'Test',
    'commit.gpgSign': 'false',
    'maintenance.auto': 'false',
  }))
    git(repo, 'config', name, value);
  const start = commit(repo, 'a.txt', 'start');
  git(repo, 'update-ref', 'refs/remotes/origin/main', start);
  git(repo, 'switch', '-qc', 'side');
  const side = commit(repo, 'side.txt', 'on the side');
  git(repo, 'switch', '-q', 'main');
  const on = commit(repo, 'a.txt', 'main goes on');
  minute++;
  git(repo, 'merge', '-q', '--no-ff', '-m', 'the side comes in', 'side');
  const merge = git(repo, 'rev-parse', 'HEAD');
  const lane = join(root, 'sample.worktrees', 'lane');
  const apart = join(root, 'sample.worktrees', 'apart');
  git(repo, 'worktree', 'add', '-q', '-b', 'work', lane, on);
  git(repo, 'worktree', 'add', '-q', '--detach', apart, side);
  const work = commit(lane, 'b.txt', 'work of the lane');
  return {
    root,
    repo,
    lane,
    git,
    commit,
    ids: { start, side, on, merge, work },
    allowed: { id: 'sample', localPath: repo, defaultBranch: 'main' },
  };
}

describe('F-174-T08 the commits of a project', () => {
  it('has every branch and worktree and main at the origin, newest first, each with its parents', async () => {
    const p = project();
    const { start, side, on, merge, work } = p.ids;
    const got = await gitHistory(p.allowed, { show: 'all', limit: 500 });
    assert.deepEqual(
      got.commits.map((c) => [c.hash, c.parents, c.subject]),
      [
        [work, [on], 'work of the lane'],
        [merge, [on, side], 'the side comes in'],
        [on, [start], 'main goes on'],
        [side, [start], 'on the side'],
        [start, [], 'start'],
      ],
    );
    assert.deepEqual(Object.fromEntries(got.commits.flatMap((c) => (c.refs.length ? [[c.subject, c.refs]] : []))), {
      'work of the lane': [{ name: 'work', kind: 'branch', worktree: 'lane' }],
      'the side comes in': [{ name: 'main', kind: 'branch' }],
      'on the side': [
        { name: 'side', kind: 'branch' },
        { name: 'apart', kind: 'worktree', worktree: 'apart' },
      ],
      start: [{ name: 'origin/main', kind: 'remote' }],
    });
    assert.deepEqual([got.commits[0]!.author, got.commits[0]!.at], ['Test', '2031-01-02T10:05:00Z']);
    assert.deepEqual([got.more, got.hidden], [false, 0]);
  });

  it('shows one branch beside main with each merge as one commit', async () => {
    const p = project();
    const { start, on, merge, work } = p.ids;
    const got = await gitHistory(p.allowed, { show: 'worktree:lane', limit: 500 });
    assert.deepEqual(
      got.commits.map((c) => [c.hash, c.parents]),
      [
        [work, [on]],
        [merge, [on]],
        [on, [start]],
        [start, []],
      ],
    );
    await assert.rejects(gitHistory(p.allowed, { show: 'worktree:none', limit: 500 }), { status: 404 });
    await assert.rejects(gitHistory(p.allowed, { show: '--all', limit: 500 }), { status: 400 });
  });

  it('begins the checkout at the branch it is on, also when that is not main', async () => {
    const p = project();
    p.git(p.repo, 'switch', '-q', 'side');
    const got = await gitHistory(p.allowed, { show: 'checkout', limit: 500 });
    assert.ok(got.commits.some((c) => c.hash === p.ids.side));
    p.git(p.repo, 'switch', '-q', '--detach', p.ids.side);
    const apart = await gitHistory(p.allowed, { show: 'checkout', limit: 500 });
    assert.ok(apart.commits.some((c) => c.hash === p.ids.side));
  });

  it('leaves out a worktree whose commit is gone, and shows the others', async () => {
    const p = project();
    // A job can write its worktree's HEAD.
    for (const gone of ['f'.repeat(40), 'fffffff', p.git(p.repo, 'rev-parse', 'main^{tree}')]) {
      writeFileSync(join(p.repo, '.git', 'worktrees', 'apart', 'HEAD'), `${gone}\n`);
      const got = await gitHistory(p.allowed, { show: 'all', limit: 500 });
      assert.equal(got.commits.length, 5, gone);
      await assert.rejects(gitHistory(p.allowed, { show: 'worktree:apart', limit: 500 }), { status: 404 }, gone);
    }
  });

  it('gives at most the number asked for, the newest, and says that there are more', async () => {
    const p = project();
    const got = await gitHistory(p.allowed, { show: 'all', limit: 2 });
    assert.deepEqual([got.commits.map((c) => c.subject), got.more], [['work of the lane', 'the side comes in'], true]);
  });

  it('hides secrets in a subject and in a branch name, and cuts a long subject', async () => {
    const p = project();
    const secret = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(2).slice(0, 36);
    p.commit(p.repo, 'c.txt', `token ${secret}`);
    p.git(p.repo, 'branch', `x-${secret}`);
    p.commit(p.repo, 'd.txt', 'long '.repeat(200));
    const got = await gitHistory(p.allowed, { show: 'all', limit: 500 });
    assert.ok(!JSON.stringify(got).includes(secret));
    assert.ok(got.commits.every((c) => c.subject.length <= 301));
    assert.equal(got.hidden, 1);
  });

  it('runs nothing of the repository and writes nothing in it', async () => {
    const p = project();
    const mark = join(p.root, 'ran');
    for (const name of ['core.fsmonitor', 'gpg.program', 'core.pager', 'core.sshCommand'])
      p.git(p.repo, 'config', name, `touch ${mark}; false`);
    p.git(p.repo, 'config', 'log.showSignature', 'true');
    const before = p.git(p.repo, 'count-objects', '-v') + p.git(p.repo, 'for-each-ref');
    await gitHistory(p.allowed, { show: 'all', limit: 500 });
    assert.equal(existsSync(mark), false);
    assert.equal(p.git(p.repo, 'count-objects', '-v') + p.git(p.repo, 'for-each-ref'), before);
  });

  it('stops after its time, and a project without a commit has none', async () => {
    const p = project();
    await assert.rejects(gitHistory(p.allowed, { show: 'all', limit: 500 }, { timeoutMs: 0 }), { status: 504 });
    const empty = join(p.root, 'empty');
    execFileSync('git', ['init', '-q', '-b', 'main', empty]);
    const got = await gitHistory({ ...p.allowed, localPath: empty }, { show: 'all', limit: 500 });
    assert.deepEqual([got.commits, got.more], [[], false]);
  });

  it('gives the side before the first commit, which every file of it differs from', async () => {
    const p = project();
    const { nothing } = await gitHistory(p.allowed, { show: 'all', limit: 500 });
    const asked = { from: nothing, to: `commit:${p.ids.start}`, way: 'everything' as const };
    const got = await compareVersions(p.allowed, asked);
    assert.deepEqual(
      got.files.map((f) => [f.path, f.state]),
      [['a.txt', 'added']],
    );
    const file = await compareFile(p.allowed, { ...asked, list: got.list, n: 0 });
    assert.match(JSON.stringify(file), /start/);
  });

  it('answers over the service to a signed-in reader only, for a configured project and a listed size', async () => {
    const p = project();
    const home = join(p.root, 'home');
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ codingRepos: [p.allowed] }), { mode: 0o600 });
    const token = 'c'.repeat(32);
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const server = makeServer(runtime, token);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const get = async (query: Record<string, string>, auth = true) => {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/coding/compare/history?`;
      const res = await fetch(url + new URLSearchParams(query), {
        headers: auth ? { Authorization: `Bearer ${token}` } : {},
      });
      return { status: res.status, body: (await res.json()) as { commits?: unknown[] } };
    };
    try {
      const asked = { repo: 'sample', show: 'all', limit: '500' };
      const got = await get(asked);
      assert.deepEqual([got.status, got.body.commits?.length], [200, 5]);
      assert.equal((await get(asked, false)).status, 401);
      assert.equal((await get({ ...asked, repo: 'other' })).status, 404);
      assert.equal((await get({ ...asked, limit: '100000' })).status, 400);
      assert.equal((await get({ ...asked, path: '/' })).status, 400);
    } finally {
      await new Promise((done) => server.close(done));
      await runtime.close();
    }
  });
});
