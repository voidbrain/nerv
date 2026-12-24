import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { compareVersions } from '../src/version-compare.ts';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** main has one commit more than `work`, whose worktree is `sample.worktrees/lane`. */
function project() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-compare-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'maintenance.auto', 'false');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'index.ts'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'start');
  git('branch', 'work');
  writeFileSync(join(repo, 'main-only.txt'), 'main\n');
  git('add', '-A');
  git('commit', '-qm', 'main goes on');
  const lane = join(root, 'sample.worktrees', 'lane');
  git('worktree', 'add', '-q', lane, 'work');
  return { root, repo, lane, allowed: { id: 'sample', localPath: repo, defaultBranch: 'main' } };
}
type Project = ReturnType<typeof project>;

describe('F-174-T32 the routes', () => {
  const token = 'c'.repeat(32);
  /** A running service on a home whose only configured project is the sample. */
  async function serve(p: Project) {
    const home = join(p.root, 'home');
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ codingRepos: [p.allowed] }), { mode: 0o600 });
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const server = makeServer(runtime, token);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/coding/compare`;
    return {
      runtime,
      get: async (path: string, query: Record<string, string> | string[][] = {}, auth = true) => {
        const res = await fetch(`${base}${path}?${new URLSearchParams(query as Record<string, string>)}`, {
          headers: auth ? { Authorization: `Bearer ${token}` } : {},
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      },
      close: async () => {
        await new Promise<void>((done) => server.close(() => done()));
        await runtime.close();
      },
    };
  }
  const query = { repo: 'sample', from: 'main', to: 'worktree:lane', way: 'everything' };

  it('answers only when signed in, for a configured project by its id, with exactly its own fields', async () => {
    const p = project();
    const s = await serve(p);
    try {
      for (const path of ['', '/file', '/projects', '/sides'])
        assert.equal((await s.get(path, query, false)).status, 401, path);
      assert.deepEqual((await s.get('/projects')).body, { projects: ['sample'] });
      assert.equal((await s.get('/sides', { repo: 'sample' })).body.defaultBranch, 'main');
      for (const repo of [p.repo, '../sample', 'other', ''])
        for (const [path, q] of [
          ['', { ...query, repo }],
          ['/file', { ...query, repo, list: 'a'.repeat(64), n: '0' }],
          ['/sides', { repo }],
        ] as const)
          assert.equal((await s.get(path, q)).status, 404, `${path} ${repo}`);
      for (const q of [
        { ...query, extra: '1' },
        { repo: 'sample' },
        { ...query, way: 'other' },
        { ...query, from: '--output=x' },
        [...Object.entries(query), ['repo', 'sample']],
      ])
        assert.equal((await s.get('', q as Record<string, string>)).status, 400, JSON.stringify(q));
      const { list, files } = (await s.get('', query)).body as { list: string; files: { path: string }[] };
      assert.deepEqual(
        files.map((f) => f.path),
        ['main-only.txt'],
      );
      const file = await s.get('/file', { ...query, list, n: '0' });
      assert.equal(file.status, 200);
      assert.deepEqual([file.body.before, file.body.after], [{ text: 'main\n', hidden: false }, { missing: 'absent' }]);
      for (const [q, wanted] of [
        [{ ...query, list, n: '1' }, 404],
        [{ ...query, list: 'a'.repeat(64), n: '0' }, 409],
        [{ ...query, list, n: '-1' }, 400],
        [{ ...query, list: '../x', n: '0' }, 400],
        [{ ...query, list, n: '0', path: '.env' }, 400],
      ] as const)
        assert.equal((await s.get('/file', q)).status, wanted, JSON.stringify(q));
    } finally {
      await s.close();
    }
  });

  it('writes nothing in the ledger for a comparison that is refused because two run', async () => {
    const p = project();
    const s = await serve(p);
    try {
      const two = [1, 2].map(() => compareVersions(p.allowed, { from: 'main', to: 'branch:work', way: 'everything' }));
      assert.equal((await s.get('', query)).status, 503);
      assert.deepEqual(await s.runtime.sorties(), []);
      await Promise.all(two);
    } finally {
      await s.close();
    }
  });

  it('writes one entry for a comparison and the one that follows it by itself, and no request goes round the ledger', async () => {
    const p = project();
    const s = await serve(p);
    try {
      const count = async () => (await s.runtime.sorties()).length;
      const { list } = (await s.get('', query)).body as { list: string };
      assert.equal(await count(), 1);
      for (const after of ['', 'x', 'A'.repeat(64)]) assert.equal((await s.get('', { ...query, after })).status, 400);
      // Not the list of these sides, and a list that NERV never gave: entries of their own.
      assert.equal((await s.get('', { ...query, to: 'branch:work', after: list })).status, 200);
      assert.equal((await s.get('', { ...query, after: 'a'.repeat(64) })).status, 200);
      assert.equal(await count(), 3);
      writeFileSync(join(p.lane, 'one.txt'), 'one\n');
      const second = await s.get('', { ...query, after: list });
      assert.deepEqual([second.status, await count()], [200, 3]);
      // Once: neither the same list again nor the list of the one that followed is free.
      assert.equal((await s.get('', { ...query, after: list })).status, 200);
      assert.equal(await count(), 4);
      writeFileSync(join(p.lane, 'one.txt'), 'two\n');
      const third = (await s.get('', { ...query, after: 'b'.repeat(64) })).body as { list: string };
      writeFileSync(join(p.lane, 'one.txt'), 'three\n');
      const follows = (await s.get('', { ...query, after: third.list })).body as { list: string };
      assert.equal(await count(), 5);
      await s.get('', { ...query, after: follows.list });
      assert.equal(await count(), 6);
    } finally {
      await s.close();
    }
  });

  it('keeps the two sides in the ledger, and no name or text of a file', async () => {
    const p = project();
    writeFileSync(join(p.lane, 'letter.txt'), 'words of the letter\n');
    const s = await serve(p);
    try {
      assert.equal((await s.get('', query)).status, 200);
      assert.equal((await s.get('', { ...query, to: 'worktree:gone' })).status, 404);
      const items = await s.runtime.sorties();
      assert.deepEqual(items.map((i) => [i.title, i.status]).sort(), [
        ['Compare sample: main with worktree:gone (everything)', 'failed'],
        ['Compare sample: main with worktree:lane (everything)', 'done'],
      ]);
      const events = JSON.stringify(await Promise.all(items.map((i) => s.runtime.events(i.id))));
      assert.ok(!/letter/.test(events), events);
    } finally {
      await s.close();
    }
  });
});
