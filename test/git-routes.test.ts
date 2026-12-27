// F-174-T16: from the page's request to git and the ledger, through the real processes: who may ask, what is asked, what
// is kept.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { ownerRecords } from '../src/owner-records.ts';
import { makeServer } from '../src/server.ts';
import { Terminals } from '../src/terminals.ts';
import { gitProject, run } from './fixtures/git-project.ts';
import { setup } from './fixtures/watch-runtime.ts';

const TOKEN = 't'.repeat(32);

async function base(t: TestContext, deny: string[] = [], end?: () => Promise<void>) {
  const p = gitProject();
  t.after(() => p.remove());
  const fixture = await setup([], { triggers: [] });
  t.after(() => fixture.close());
  if (deny.length) {
    writeFileSync(join(fixture.home, 'scrolls.json'), JSON.stringify({ deny }), { mode: 0o600 });
    await fixture.restart();
  }
  const { runtime } = fixture;
  let on = true;
  const terminals = new Terminals({
    folders: () => [],
    record: { open: async () => 'sortie', close: async () => {} },
    guard: (command) => command,
    installed: () => on,
    startHost: () => ({ send: () => {}, stop: async () => {} }),
  });
  const git = {
    folders: p.folders,
    record: { ...ownerRecords(runtime.nervous).git, ...(end && { end }) },
  };
  const server = makeServer(runtime, TOKEN, { terminals, git });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const call = async (path: string, bearer: string, value?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      ...(value !== undefined && { method: 'POST', body: JSON.stringify(value) }),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const session = String(
    (await call('session/exchange', '', { code: (await call('session/codes', TOKEN, {})).body.code })).body.token,
  );
  const { code } = (await call('device/codes', session, {})).body;
  const phone = String((await call('device/pair', '', { code, name: 'Phone' })).body.token);
  return { ...p, ...fixture, call, session, phone, off: () => (on = false) };
}

test('only the signed-in owner asks, from the dashboard or a paired phone, while terminals are on', async (t) => {
  const b = await base(t);
  const asks = async (bearer: string) => [
    (await b.call('git', bearer)).status,
    (await b.call('git/status', bearer, { place: 'relay/lane' })).status,
    (await b.call('git/fetch', bearer, { place: 'relay/lane' })).status,
  ];
  assert.deepEqual(await asks(b.session), [200, 200, 200]);
  assert.deepEqual(await asks(b.phone), [200, 200, 200]);
  assert.deepEqual(await asks(TOKEN), [403, 403, 403]);
  assert.deepEqual(await asks(''), [401, 401, 401]);
  b.off();
  assert.deepEqual(await asks(b.session), [403, 403, 403]);
  assert.deepEqual(await asks(b.phone), [403, 403, 403]);
});

test('a commit and a push from the phone, and what the ledger keeps of them', async (t) => {
  const b = await base(t);
  b.put(join(b.lane, 'private-name.txt'), 'x\n');
  const { body: s } = await b.call('git/status', b.phone, { place: 'relay/lane' });
  const message = 'invented words';
  const asked = { place: 'relay/lane', list: s.list, files: [0], message };
  const { status, body: made } = await b.call('git/commit', b.phone, asked);
  assert.equal(status, 200);
  assert.equal(run(b.lane, 'log', '-1', '--format=%s'), message);
  assert.equal((await b.call('git/push', b.phone, { place: 'relay/lane', head: made.head })).status, 200);
  assert.equal(run(b.origin, 'rev-parse', 'work'), made.head);
  const again = await b.call('git/commit', b.phone, asked);
  assert.deepEqual([again.status, again.body.code], [409, 'stale']);

  const tables = b.read<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const kept = JSON.stringify(tables.map(({ name }) => b.read(`SELECT * FROM "${name}"`)));
  for (const tool of ['git.commit', 'git.push']) assert.ok(kept.includes(tool), tool);
  assert.ok(kept.includes(String(made.head)));
  assert.ok(kept.includes('Phone'));
  assert.ok(kept.includes('stale'));
  assert.ok(!kept.includes('private-name'));
  assert.ok(!kept.includes(message));
});

test('a request with anything more, less or else is refused before git starts', async (t) => {
  const b = await base(t);
  const place = 'relay/lane';
  const cases: [string, unknown, number, string?][] = [
    ['git/fetch', { place, remote: 'elsewhere' }, 400, 'asked'],
    ['git/push', { place }, 400, 'asked'],
    ['git/push', { place, head: 'x', force: true }, 400, 'asked'],
    ['git/commit', { place, list: 'x', files: ['a.txt'], message: 'x' }, 400, 'asked'],
    ['git/commit', { place, list: 'x', files: 0, message: 'x' }, 400, 'asked'],
    ['git/switch', { place, branch: ['work'] }, 400, 'asked'],
    ['git/branch', { place, name: 'a\0b' }, 400, 'asked'],
    ['git/status', { place: '../relay' }, 404, 'gone'],
    ['git/status', { place: b.lane }, 404, 'gone'],
    ['git/reset', { place }, 404],
    ['git/constructor', { place }, 404],
  ];
  for (const [path, value, status, code] of cases) {
    const got = await b.call(path, b.session, value);
    assert.deepEqual([got.status, got.body.code], [status, code], `${path} ${JSON.stringify(value)}`);
  }
  assert.ok(!JSON.stringify(b.read('SELECT * FROM events')).includes('git.'));
});

test("the owner's rules refuse an action before git starts", async (t) => {
  const b = await base(t, ['git.push']);
  b.put(join(b.lane, 'a.txt'), 'two\n');
  run(b.lane, 'commit', '-qam', 'second');
  const { body: s } = await b.call('git/status', b.session, { place: 'relay/lane' });
  const got = await b.call('git/push', b.session, { place: 'relay/lane', head: s.head });
  assert.deepEqual([got.status, got.body.code], [403, 'rules']);
  assert.doesNotMatch(run(b.origin, 'for-each-ref'), /heads\/work/);
  assert.equal((await b.call('git/fetch', b.session, { place: 'relay/lane' })).status, 200);
});

test('an answer comes once and after its end was written down, also when that could not be written', async (t) => {
  let ended = false;
  const b = await base(t, [], async () => {
    await new Promise((done) => setTimeout(done, 50));
    ended = true;
    throw new Error('the ledger is closed');
  });
  const got = await b.call('git/fetch', b.session, { place: 'relay/lane' });
  assert.deepEqual([got.status, ended], [200, true]);
});
