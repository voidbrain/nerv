/** B-655: a path that NERV does not show is selected in Finder. Never with the real Finder: each opener here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finderOf, selectInFinder } from '../src/finder.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Terminals } from '../src/terminals.ts';

test('Finder is asked to select, never to open', async () => {
  const asked: unknown[] = [];
  const start = async (...all: unknown[]) => void asked.push(all);
  for (const path of ['/a/b c.command', '/Applications/An App.app', "/a/$(x) '\n", '/-R'])
    await selectInFinder(path, start);
  assert.deepEqual(asked, [
    ['/usr/bin/open', ['-R', '/a/b c.command']],
    ['/usr/bin/open', ['-R', '/Applications/An App.app']],
    ['/usr/bin/open', ['-R', "/a/$(x) '\n"]],
    ['/usr/bin/open', ['-R', '/-R']],
  ]);
  asked.length = 0;
  for (const bad of ['', '-a', '-a/x', 'a/b', '~/a', 'https://example.org', 'file:///a', '/a\0b'])
    await assert.rejects(selectInFinder(bad, start), JSON.stringify(bad));
  assert.deepEqual(asked, []);
});

test('only a Mac has a Finder', () => {
  assert.equal(finderOf('linux'), undefined);
  assert.equal(finderOf('win32'), undefined);
  assert.equal(finderOf('darwin'), selectInFinder);
});

/** NERV with invented folders and an invented Finder; `finder: false` as on a base that is no Mac. */
async function base(t: TestContext, { finder = true, fails = false } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-finder-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  for (const folder of ['.nerv/notes', '.ssh', 'code/relay/docs']) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, '.nerv/notes/plan.txt'), 'invented');
  writeFileSync(join(home, 'code/relay/docs/plan.md'), 'invented');
  const selected: string[] = [];
  const token = 't'.repeat(32);
  const store = new Store(':memory:', undefined, { home });
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => '', close: async () => {} },
    startHost: () => ({ send: () => {}, stop: async () => {} }),
    guard: (command) => command,
  });
  const projects = [{ id: 'relay', label: 'relay', path: join(home, 'code/relay') }];
  const server = makeServer(store, token, {
    terminals,
    files: () => ({ home, projects, denied: [join(home, '.nerv')] }),
    ...(finder && {
      finder: async (path: string) => {
        if (fails) throw new Error('invented');
        selected.push(path);
      },
    }),
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
  });
  const { port } = server.address() as AddressInfo;
  /** As a page of this base sends it: fetch of Node would leave the origin out. */
  const call = (path: string, bearer: string, value: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((done, fail) => {
      const own = { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, ...headers };
      const auth = bearer ? { authorization: `Bearer ${bearer}` } : {};
      const to = { host: '127.0.0.1', port, path: `/api/${path}`, method: 'POST', headers: { ...own, ...auth } };
      const req = request(to, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (part) => (text += part));
        res.on('end', () => done({ status: res.statusCode!, body: JSON.parse(text) as Record<string, unknown> }));
      });
      req.on('error', fail);
      req.end(JSON.stringify(value));
    });
  const { code } = (await call('session/codes', token, {})).body;
  const session = (await call('session/exchange', '', { code })).body.token as string;
  return { home, store, token, session, selected, call };
}
const at = (...targets: string[]) => ({ targets: targets.map((target) => ({ target })) });

test('a path that NERV does not show is selected in Finder for the owner on this Mac', async (t) => {
  const { home, session, selected, call } = await base(t);
  const found = await call('files/find', session, at('~/.nerv/notes/'));
  assert.deepEqual([found.status, found.body.code, found.body.finder], [403, 'not-shown', true]);
  symlinkSync(join(home, '.nerv/notes'), join(home, 'code/way'));
  for (const [printed, real] of [
    [`${home}/.nerv/notes/`, '.nerv/notes'],
    ['~/.nerv/notes/plan.txt', '.nerv/notes/plan.txt'],
    ['~/code/../.nerv/notes', '.nerv/notes'],
    ['~/code/way/plan.txt', '.nerv/notes/plan.txt'],
  ] as const) {
    const r = await call('files/finder', session, at(printed));
    assert.deepEqual([r.status, r.body], [200, {}], printed);
    assert.deepEqual(selected.splice(0), [join(home, real)], printed);
  }
  // Of several readings of one printed path the first that is there.
  await call('files/finder', session, at('~/.nerv/notes/plan.txtSee', '~/.nerv/notes/plan.txt', '~/.nerv'));
  assert.deepEqual(selected.splice(0), [join(home, '.nerv/notes/plan.txt')]);
  // A link in a file starts at that file.
  const from = { place: 'project:relay', path: 'docs/plan.md' };
  await call('files/finder', session, { ...at('../../../.ssh'), from });
  assert.deepEqual(selected.splice(0), [join(home, '.ssh')]);
});

test('the answer does not tell whether a closed path is there', async (t) => {
  const { session, selected, call } = await base(t);
  const there = await call('files/finder', session, at('~/.nerv/notes/plan.txt'));
  assert.equal(selected.splice(0).length, 1);
  for (const target of [
    '~/.nerv/notes/none.txt',
    '~/.ssh/none/deeper',
    '-a',
    'plan.txt',
    'file://elsewhere.example/etc',
  ])
    assert.deepEqual(await call('files/finder', session, at(target)), there, target);
  assert.deepEqual(selected, []);
});

test('nobody else reaches Finder, and no path is kept', async (t) => {
  const { store, token, session, selected, call } = await base(t);
  const path = at('~/.nerv/notes/plan.txt');
  assert.equal((await call('files/finder', '', path)).status, 401);
  assert.equal((await call('files/finder', token, path)).status, 403, 'the admin token, which programs hold');
  for (const name of ['x-forwarded-for', 'tailscale-user-login']) {
    const headers = { [name]: '192.0.2.1' };
    assert.equal((await call('files/finder', session, path, headers)).status, 403, 'a browser elsewhere');
    const found = await call('files/find', session, path, headers);
    assert.deepEqual([found.body.code, 'finder' in found.body], ['not-shown', false]);
  }
  for (const wrong of [{}, { targets: [] }, { targets: [{}] }, { targets: 'x' }])
    assert.equal((await call('files/finder', session, wrong)).status, 403, JSON.stringify(wrong));
  const remote = { ...path, from: { place: 'ssh:invented', path: 'a' } };
  assert.notEqual((await call('files/finder', session, remote)).status, 200, 'a file of another computer');
  assert.deepEqual(selected, []);
  await call('files/finder', session, path);
  assert.equal(selected.length, 1);
  const kept = store.ledger.sorties(20).flatMap((s) => store.ledger.events((s as { id: string }).id));
  assert.equal(JSON.stringify(kept).includes('plan.txt'), false);
});

test('a base that is no Mac offers no Finder', async (t) => {
  const { session, call } = await base(t, { finder: false });
  const path = at('~/.nerv/notes/plan.txt');
  assert.equal('finder' in (await call('files/find', session, path)).body, false);
  assert.equal((await call('files/finder', session, path)).status, 403);
});

test('a Finder that does not answer is said', async (t) => {
  const { session, call } = await base(t, { fails: true });
  const r = await call('files/finder', session, at('~/.nerv/notes/plan.txt'));
  assert.deepEqual([r.status, r.body.code], [503, 'finder']);
});

test('a path that opens, or is not there, has no such button', async (t) => {
  const { session, call } = await base(t);
  assert.equal((await call('files/find', session, at('~/code/relay/docs/plan.md'))).status, 200);
  const gone = await call('files/find', session, at('~/code/relay/docs/none.md'));
  assert.deepEqual([gone.body.code, 'finder' in gone.body], ['gone', false]);
});
