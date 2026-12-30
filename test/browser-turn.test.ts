// F-130-T59: the page's half changes at every renewal, and one that is over ends the sign-in it was of. Several tabs at
// once and answers that never came sign nobody out. Then: what a pasted admin token leaves in the tab, a login code that
// was used before, and Sign out where the tab and the browser are of two sign-ins. Invented tokens only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ADMIN, api, Browser, folder, HALF, listed, nerv, storage, tab } from './fixtures/browser-sign-in.ts';

const LATER = 61_000;

test('each renewal replaces the half of the page; an older one ends the sign-in, its sessions, and tells the owner', async (t) => {
  let now = Date.now();
  const dir = folder(t);
  const at = await nerv(dir, () => now);
  const chrome = new Browser(at);
  const session = await chrome.open();
  const kept = chrome.copy();
  assert.equal((await chrome.resume()).status, 200);
  assert.notEqual(chrome.page, kept.page);
  assert.ok(!readFileSync(join(dir, 'browsers.json'), 'utf8').includes(chrome.page.slice(40)));
  now += LATER;
  const old = await kept.resume();
  assert.deepEqual([old.status, old.value.old, old.value.token], [401, true, undefined]);
  assert.equal((await api(at, session)).status, 401, 'its sessions end');
  assert.equal((await chrome.resume()).status, 401, 'for whoever holds the newer one too');
  assert.deepEqual([await listed(at), at.copies], [[], ['Chrome · Mac']]);
});

test('whoever renews second is found out, also when the copy was used first', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const kept = chrome.copy();
  for (let i = 0; i < 3; i++) {
    now += LATER;
    assert.equal((await kept.resume()).status, 200);
  }
  now += LATER;
  assert.equal((await chrome.resume()).value.old, true);
  assert.equal((await kept.resume()).status, 401);
  assert.deepEqual(await listed(at), []);
});

test('no renewal leaves the half as it is, and none goes back to an earlier one', async (t) => {
  const at = await nerv(folder(t));
  const chrome = new Browser(at);
  await chrome.open();
  const first = chrome.page;
  const ask = async (next?: unknown) => (await chrome.ask('resume', { page: chrome.page, next })).status;
  assert.equal(await ask(first.slice(32)), 400);
  assert.equal(await ask(), 400);
  assert.equal(await ask('x'), 400);
  assert.equal((await chrome.resume()).status, 200);
  assert.equal(await ask(first.slice(32)), 400);
  assert.equal((await chrome.resume()).status, 200, 'a refused one changes nothing');
});

test('12 renewals together all get a session, and the browser stays signed in', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const tabs = Array.from({ length: 12 }, () => chrome.copy());
  const answers = await Promise.all(tabs.map((one) => one.resume()));
  assert.deepEqual(
    answers.map((a) => a.status),
    Array(12).fill(200),
  );
  assert.equal(answers.filter((a) => a.value.turned === true).length, 1, 'one of them replaced it');
  now += LATER;
  const winner = tabs[answers.findIndex((a) => a.value.turned === true)]!;
  assert.equal((await winner.resume()).status, 200);
  assert.deepEqual(at.copies, []);
});

test('an answer that never came signs nobody out, however late the page asks again, also over a restart', async (t) => {
  let now = Date.now();
  const dir = folder(t);
  const at = await nerv(dir, () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const before = chrome.copy();
  const sent = { page: chrome.page, next: chrome.next() };
  await chrome.ask('resume', sent); // answered, and the page never saw it
  await at.stop();
  const again = await nerv(dir, () => now, ADMIN, at.port);
  now += 10 * 24 * 3600_000;
  const late = await before.ask('resume', sent);
  assert.deepEqual([late.status, late.value.turned], [200, true]);
  assert.equal((await before.resume()).status, 200);
  assert.deepEqual(again.copies, []);
});

test('a new sign-in of the same browser takes the place of the one it lost the half of', async (t) => {
  const at = await nerv(folder(t));
  const chrome = new Browser(at);
  await chrome.open();
  const kept = chrome.copy();
  chrome.page = '';
  await chrome.open();
  assert.equal((await listed(at)).length, 1);
  assert.equal((await kept.resume()).status, 401);
  assert.equal((await chrome.resume()).status, 200);
});

test('Sign out ends the sign-in of the tab and the one the browser holds now', async (t) => {
  const at = await nerv(folder(t));
  const first = new Browser(at);
  const tabs = await first.open();
  const second = new Browser(at);
  const other = await second.open();
  const out = await second.ask('end', { page: second.page }, { authorization: 'Bearer ' + tabs });
  assert.equal(out.status, 200);
  for (const session of [tabs, other]) assert.equal((await api(at, session)).status, 401);
  assert.equal((await first.resume()).status, 401);
  assert.deepEqual(await listed(at), []);
});

test('the admin token signs the browser in and gets an ordinary session of it in the same answer', async (t) => {
  const at = await nerv(folder(t));
  const chrome = new Browser(at);
  const made = await chrome.ask('remember', { page: '' }, { authorization: 'Bearer ' + ADMIN });
  assert.equal(made.status, 201);
  const session = made.value.token as string;
  assert.equal((await listed(at, session))[0]!.current, true);
  await api(at, ADMIN, 'devices/' + (await listed(at))[0]!.id, 'DELETE');
  assert.equal((await api(at, session)).status, 401);
});

// The page's side.

test('after a pasted admin token the tab goes on with an ordinary session and drops the token', async () => {
  const shared = storage();
  const { session, own } = tab(shared, (path, _body, bearer) =>
    path === 'session/remember' && bearer === ADMIN ? [201, { page: HALF, token: 's1' }] : [401, {}],
  );
  await session.signIn(ADMIN);
  assert.equal(session.token(), ADMIN);
  await session.remember();
  assert.deepEqual([session.token(), session.memoryOnly()], ['s1', false]);
  assert.match(own.map.get('nerv.session')!, /s1/, 'a reload stays signed in');
});

test('where the browser could not be signed in, the tab keeps the token in memory and says so', async () => {
  const shared = storage();
  const { session, own } = tab(shared, (path) => (path === 'session/remember' ? [500, {}] : [200, {}]));
  await session.signIn(ADMIN);
  await session.remember();
  assert.deepEqual([session.token(), session.memoryOnly(), session.notRemembered()], [ADMIN, true, true]);
  assert.deepEqual([own.map.size, shared.map.size], [0, 0]);
});

test('Sign out while the browser is being signed in keeps nothing of it', async () => {
  const shared = storage();
  let signOut = () => {};
  const { session, own } = tab(shared, (path) => {
    if (path === 'session/remember') signOut();
    return [201, { page: HALF, token: 's1' }];
  });
  signOut = () => session.end('elsewhere');
  await session.signIn(ADMIN);
  await session.remember();
  assert.deepEqual([session.token(), own.map.size, shared.map.size], ['', 0, 0]);
});

test('the page keeps what it asks for before it asks, repeats it after no answer, then replaces it once more', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF + '00000005' + 'd'.repeat(32));
  const asked: { page: string; next: string }[] = [];
  const one = tab(shared, (_path, body) => {
    asked.push(body as (typeof asked)[number]);
    assert.ok([...shared.map.values()].includes(asked.at(-1)!.next), 'kept before it is sent');
    return asked.length === 1 ? new TypeError('invented') : [200, { token: 's' + asked.length, turned: true }];
  });
  await one.session.start(null);
  assert.deepEqual(asked[1], asked[0], 'the same again');
  assert.equal(asked[2]!.page, HALF + asked[0]!.next);
  assert.equal(shared.map.get('nerv.browser'), HALF + asked[2]!.next);
  assert.match(asked[0]!.next, /^00000006[a-f0-9]{32}$/);
  assert.equal(shared.map.size, 1);
  assert.equal(one.session.token(), 's3');
});

test('a tab that was overtaken by another one keeps the newer half and stays signed in', async () => {
  const shared = storage();
  const page = (n: number) => HALF + n.toString(16).padStart(8, '0') + 'd'.repeat(32);
  shared.setItem('nerv.browser', page(1));
  const slow = tab(shared, (_path, body) => {
    if (body.page === page(1)) shared.setItem('nerv.browser', page(2));
    return body.page === page(1) ? [401, {}] : [200, { token: 's2', turned: false }];
  });
  await slow.session.start(null);
  assert.deepEqual([slow.session.token(), shared.map.get('nerv.browser')], ['s2', page(2)]);
});

test('a sign-in that ended because an older half came back is said in words of its own', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  const { session } = tab(shared, () => [401, { old: true }]);
  await session.start(null);
  assert.deepEqual([session.token(), session.ended()], ['', 'old']);
});

test('a login code that was used before is said, also in a browser that is signed in', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  const { session } = tab(shared, (path) => (path === 'session/exchange' ? [401, {}] : [200, { token: 's1' }]));
  await session.start('f'.repeat(32));
  assert.deepEqual([session.token(), session.startFailure()], ['s1', 'code']);
  session.leavePage();
  assert.equal(session.startFailure(), null, 'until the next page');
});
