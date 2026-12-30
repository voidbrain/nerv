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
  assert.equal((await chrome.resume()).status, 200, 'the new one is in use');
  const old = await kept.resume();
  assert.deepEqual([old.status, old.value.old, old.value.token], [401, true, undefined]);
  assert.equal((await api(at, session)).status, 401, 'its sessions end');
  assert.equal((await chrome.resume()).status, 401, 'for whoever holds the newer one too');
  assert.deepEqual([await listed(at), at.copies], [[], ['Chrome · Mac']]);
});

test('a browser that lost its new half before it was used goes on with the one before, and nobody is alarmed', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  for (let i = 0; i < 3; i++) {
    const before = chrome.copy();
    now += LATER;
    assert.equal((await chrome.resume()).status, 200);
    Object.assign(chrome, { page: before.page }); // it crashed: what it wrote last is gone
    now += 3 * LATER;
    const back = await chrome.resume();
    assert.deepEqual([back.status, back.value.turned], [200, true]);
  }
  now += LATER;
  assert.equal((await chrome.resume()).status, 200);
  assert.deepEqual([(await listed(at)).length, at.copies], [1, []]);
});

test('nerv open after such a loss signs in as ever', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const before = chrome.copy();
  await chrome.resume();
  now += LATER;
  await before.open();
  assert.equal((await before.resume()).value.turned, true);
  assert.deepEqual([(await listed(at)).length, at.copies], [1, []]);
});

test('of two that hold the half before and the new one, whoever renews second ends both', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const before = chrome.copy();
  await chrome.resume();
  now += LATER;
  const session = (await before.resume()).value.token as string;
  const second = await chrome.resume();
  assert.deepEqual([second.status, second.value.old], [401, true]);
  assert.equal((await before.resume()).status, 401);
  assert.equal((await api(at, session)).status, 401);
  assert.deepEqual([await listed(at), at.copies.length], [[], 1]);
});

test('taking the half before ends every other session of the sign-in; of two that took it, the first is found out', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  const first = await chrome.open();
  const before = chrome.copy();
  const second = (await chrome.resume()).value.token as string;
  now += LATER;
  const again = before.copy();
  const third = (await before.resume()).value.token as string;
  assert.deepEqual(
    await Promise.all([first, second, third].map(async (s) => (await api(at, s)).status)),
    [401, 401, 200],
  );
  assert.deepEqual(at.copies, []);
  now += LATER;
  // A second crash in a row looks the same, so it is taken again; the one who took it first has to renew at once.
  const fourth = (await again.resume()).value.token as string;
  assert.deepEqual([(await api(at, third)).status, (await api(at, fourth)).status], [401, 200]);
  assert.equal((await before.resume()).value.old, true);
  assert.equal((await api(at, fourth)).status, 401);
  assert.deepEqual([await listed(at), at.copies.length], [[], 1]);
});

test('once the browser says that it keeps the new half, the one before is over; an outdated word changes nothing', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  const before = chrome.copy();
  const session = (await chrome.resume()).value.token as string;
  const kept = async (page: string, bearer = session) =>
    (await chrome.ask('kept', { page }, { authorization: 'Bearer ' + bearer })).status;
  assert.equal(await kept(before.page), 200);
  assert.equal(await kept(chrome.page, 'x'), 401);
  assert.deepEqual(at.copies, []);
  assert.equal(await kept(chrome.page), 200);
  now += LATER;
  assert.equal((await before.resume()).value.old, true);
  assert.deepEqual(await listed(at), []);
});

test('a new sign-in names the older one with the same browser name, and its address', async (t) => {
  const at = await nerv(folder(t));
  const first = new Browser(at);
  await first.open();
  const same = async (one: Browser, page = one.page) => {
    const made = await one.ask('remember', { page }, { authorization: 'Bearer ' + ADMIN });
    assert.equal(made.status, 201);
    return ((made.value.others ?? []) as { id: string; name: string; address: string }[]).map((o) => [
      o.name,
      o.address,
    ]);
  };
  const host = `127.0.0.1:${at.port}`;
  assert.deepEqual(await same(first), [], 'it is signed in already');
  const second = new Browser({ ...at, url: `http://localhost:${at.port}` });
  assert.deepEqual(await same(second), [['Chrome · Mac', host]]);
  assert.deepEqual(
    (await listed(at)).map((b) => (b as unknown as { address: string }).address),
    [host, `localhost:${at.port}`],
  );
});

test('a browser that comes back after Sign out, Revoke, 30 days or a lost half names no older one', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  const back = async () => {
    const made = await chrome.ask('remember', { page: chrome.page }, { authorization: 'Bearer ' + ADMIN });
    assert.deepEqual([made.status, made.value.others], [201, undefined]);
    assert.equal((await listed(at)).length, 1);
    return made.value.token as string;
  };
  const session = await back();
  await chrome.ask('end', { page: chrome.page }, { authorization: 'Bearer ' + session });
  chrome.page = '';
  await back();
  await api(at, ADMIN, 'devices/' + (await listed(at))[0]!.id, 'DELETE');
  await back();
  now += 31 * 24 * 3600_000;
  await back();
  chrome.page = '';
  await back();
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

test('two minutes after a renewal the page says that it keeps the new half, unless it has another one by then', async () => {
  const run = async (meanwhile: (shared: ReturnType<typeof storage>) => void) => {
    const shared = storage();
    shared.setItem('nerv.browser', HALF + '00000001' + 'd'.repeat(32));
    const waits: [number, () => void][] = [];
    const told: unknown[] = [];
    const one = tab(
      shared,
      (path, body, bearer) => {
        if (path === 'session/kept') told.push([body.page, bearer]);
        return [200, { token: 's1', turned: true }];
      },
      { later: (ms, run) => void waits.push([ms, run]) },
    );
    await one.session.start(null);
    const page = shared.map.get('nerv.browser');
    meanwhile(shared);
    assert.deepEqual(
      waits.map(([ms]) => ms),
      [120_000],
    );
    waits[0]![1]();
    return { told, page };
  };
  const stayed = await run(() => {});
  assert.deepEqual(stayed.told, [[stayed.page, 's1']]);
  assert.deepEqual((await run((shared) => shared.setItem('nerv.browser', HALF))).told, []);
  assert.deepEqual((await run((shared) => shared.removeItem('nerv.browser'))).told, []);
});

test('a slow answer never puts an older half over a newer one', async () => {
  const page = (n: number, c: string) => HALF + n.toString(16).padStart(8, '0') + c.repeat(32);
  const after = async (meanwhile: string) => {
    const shared = storage();
    shared.setItem('nerv.browser', page(1, 'a'));
    let next = '';
    const slow = tab(shared, (_path, body) => {
      next = body.next as string;
      shared.setItem('nerv.browser', meanwhile);
      return [200, { token: 's1', turned: true }];
    });
    await slow.session.start(null);
    return shared.map.get('nerv.browser') === HALF + next ? 'its own' : shared.map.get('nerv.browser');
  };
  assert.equal(await after(page(3, 'b')), page(3, 'b'));
  assert.equal(await after(page(2, 'b')), 'its own', 'NERV counts the one it answered with');
  const newSignIn = 'e'.repeat(32) + page(0, 'b').slice(32);
  assert.equal(await after(newSignIn), newSignIn, 'another tab signed in anew meanwhile');
});

test('the page keeps what a new sign-in says of an older one until the next page', async () => {
  const other = { id: '0'.repeat(16), name: 'Chrome · Mac', address: '127.0.0.1:1', created: 0 };
  const { session } = tab(storage(), () => [200, { token: 's1', page: HALF, others: [other] }]);
  await session.start('f'.repeat(32));
  assert.deepEqual(session.others(), [other]);
  await session.revokeOther(other.id);
  assert.deepEqual(session.others(), []);
});
