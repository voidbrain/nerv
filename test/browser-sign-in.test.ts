// F-130-T59 (docs/decisions/browser-sign-in.md): a browser stays signed in for 30 days, renewed when it is used. Over
// HTTP with the real server: a stand-in browser keeps the cookie and the page's half as Chrome would. Then the page's
// own side, web/src/session.ts. Invented tokens only.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { formatDevices } from '../src/device-book.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { Session, type SessionDeps } from '../web/src/session.ts';

const DAY = 24 * 3600_000;
const ADMIN = 'a'.repeat(32);
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/149.0 Safari/537.36';

const running: (() => Promise<void>)[] = [];
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-browser-'));
  t.after(async () => {
    // Also when the test failed: a server left open would never let this file end.
    await Promise.all(running.splice(0).map((stop) => stop()));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

interface Nerv {
  url: string;
  port: number;
  attacks: string[];
  stop(): Promise<void>;
}
async function nerv(dir: string, clock?: () => number, admin = ADMIN, port = 0): Promise<Nerv> {
  const store = new Store(join(dir, 'nerv.sqlite'));
  const attacks: string[] = [];
  const server = makeServer(store, admin, {
    sessionFile: join(dir, 'sessions.json'),
    deviceFile: join(dir, 'devices.json'),
    browserFile: join(dir, 'browsers.json'),
    onAttack: (what) => void attacks.push(what),
    clock,
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const at = (server.address() as { port: number }).port;
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= new Promise<void>((done) => {
      server.close(() => {
        store.close();
        done();
      });
      server.closeAllConnections();
    }));
  running.push(stop);
  return {
    url: `http://127.0.0.1:${at}`,
    port: at,
    attacks,
    stop,
  };
}

type Answer = { status: number; value: Record<string, unknown>; cookie: string | null };
/**
 * No connection is kept: the next NERV on the same port would get one of the last.
 * One browser: its cookie and the page's half. `ask` sends what a page of `origin` would.
 */
class Browser {
  cookie = '';
  page = '';
  readonly at: Nerv;
  constructor(at: Nerv) {
    this.at = at;
  }
  async ask(path: string, body: unknown, more: Record<string, string> = {}): Promise<Answer> {
    const response = await fetch(this.at.url + '/api/session/' + path, {
      method: 'POST',
      headers: {
        connection: 'close',
        'content-type': 'application/json',
        'user-agent': CHROME,
        origin: this.at.url,
        ...(this.cookie && { cookie: this.cookie }),
        ...more,
      },
      body: JSON.stringify(body),
    });
    const cookie = response.headers.get('set-cookie');
    const value = (await response.json()) as Record<string, unknown>;
    if (cookie) this.cookie = cookie.split(';')[0]!;
    if (typeof value.page === 'string') this.page = value.page;
    return { status: response.status, value, cookie };
  }
  resume = (more?: Record<string, string>) => this.ask('resume', { page: this.page }, more);
  /** `nerv open` in this browser: its 12-hour session. */
  async open(): Promise<string> {
    const { code } = (await (
      await fetch(this.at.url + '/api/session/codes', {
        method: 'POST',
        headers: { connection: 'close', authorization: 'Bearer ' + ADMIN },
      })
    ).json()) as { code: string };
    const answer = await this.ask('exchange', { code, page: this.page });
    assert.equal(answer.status, 200);
    return answer.value.token as string;
  }
}
const api = async (at: Nerv, token: string, path = 'doctor', method = 'GET') => {
  const r = await fetch(`${at.url}/api/${path}`, {
    method,
    headers: { connection: 'close', authorization: 'Bearer ' + token },
  });
  return { status: r.status, value: (await r.json()) as Record<string, unknown> };
};
type Listed = { id: string; name: string; current: boolean };
const listed = async (at: Nerv, token = ADMIN) => (await api(at, token, 'devices')).value.browsers as Listed[];

test('a login code signs the browser in: a hash is kept, the cookie is closed to scripts, a restart changes nothing', async (t) => {
  const dir = folder(t);
  const first = await nerv(dir);
  const chrome = new Browser(first);
  const session = await chrome.open();
  assert.equal((await api(first, session)).status, 200);
  const again = await chrome.resume();
  assert.equal(again.status, 200);
  assert.match(again.cookie!, /; Path=\/api\/session\/; Max-Age=2592000; HttpOnly; SameSite=Strict$/);
  assert.match(
    (await chrome.resume({ origin: `https://127.0.0.1:${first.port}` })).cookie!,
    /; Secure$/,
    'where the address is https',
  );
  assert.match(chrome.cookie, new RegExp(`^nerv_browser_${first.port}=[a-f0-9]{32}$`));
  assert.deepEqual(
    (await listed(first, session)).map((b) => [b.name, b.current]),
    [['Chrome · Mac', true]],
  );
  await chrome.open();
  assert.equal((await listed(first)).length, 1, 'the same browser is one line');

  const file = readFileSync(join(dir, 'browsers.json'), 'utf8');
  for (const secret of [chrome.page, chrome.cookie.split('=')[1]!, session]) assert.ok(!file.includes(secret));
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'browsers.json')).mode & 0o777, 0o600);
  await first.stop();

  const second = await nerv(dir, undefined, ADMIN, first.port);
  const after = await chrome.resume();
  assert.equal((await api(second, after.value.token as string)).status, 200, 'after a restart');
  await api(second, ADMIN, `devices/${(await listed(second))[0]!.id}`, 'DELETE');
  assert.equal((await api(second, session)).status, 401, 'a session of before the restart ends with its browser');
});

test('each use starts the 30 days again; without one they end', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const chrome = new Browser(at);
  await chrome.open();
  now += 29 * DAY;
  assert.equal((await chrome.resume()).status, 200);
  now += 29 * DAY;
  assert.equal((await chrome.resume()).status, 200, 'day 58, used on day 29');
  now += 31 * DAY;
  assert.equal((await chrome.resume()).status, 401);
  assert.deepEqual(await listed(at), []);
});

test('Sign out, Revoke, sessions revoke and a new admin token each end the browser and its open sessions', async (t) => {
  const dir = folder(t);
  const at = await nerv(dir);
  const [chrome, firefox] = [new Browser(at), new Browser(at)];
  const tabs = [await chrome.open(), (await chrome.resume()).value.token as string];
  const other = await firefox.open();
  const out = await chrome.ask('end', { page: chrome.page }, { authorization: 'Bearer ' + tabs[1]! });
  assert.equal(out.status, 200);
  assert.match(out.cookie!, /=; .*Max-Age=0/);
  for (const tab of tabs) assert.equal((await api(at, tab)).status, 401, 'every tab of that browser');
  assert.equal((await api(at, other)).status, 200, 'not the other browser');
  assert.equal((await chrome.resume()).status, 401);

  const mine = (await listed(at, other))[0]!;
  assert.equal((await api(at, other, `devices/${mine.id}`, 'DELETE')).status, 200);
  assert.equal((await api(at, other)).status, 401, 'revoked');
  assert.equal((await firefox.resume()).status, 401);

  await chrome.open();
  await api(at, ADMIN, 'session/revoke', 'POST');
  assert.equal((await chrome.resume()).status, 401);
  await chrome.open();
  await at.stop();
  await nerv(dir, undefined, 'b'.repeat(32), at.port);
  assert.equal((await chrome.resume()).status, 401, 'a new admin token');
});

test('neither half is worth anything alone, and another site, port or kind of request gets nothing', async (t) => {
  const at = await nerv(folder(t));
  const chrome = new Browser(at);
  await chrome.open();
  const { cookie, page } = chrome;
  const from = async (more: Record<string, string>) => (await chrome.resume(more)).status;
  assert.equal(await from({ origin: `http://127.0.0.1:${at.port + 1}` }), 403, 'another port of this host');
  assert.equal(await from({ origin: 'https://example.com' }), 403);
  assert.equal(await from({ 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await from({ 'content-type': 'text/plain' }), 415);
  const bare = await fetch(at.url + '/api/session/resume', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ page }),
  });
  assert.equal(bare.status, 403, 'no page asks');
  assert.ok(at.attacks.length >= 4);
  assert.ok(!at.attacks.join().includes(page));

  chrome.page = '0'.repeat(32);
  assert.equal(await from({}), 401, 'the cookie alone, as another app of this host is given it');
  chrome.page = page;
  chrome.cookie = '';
  assert.equal(await from({}), 401, 'the half of the page alone');
  for (const wrong of ['', 'x', page + page]) assert.equal((await chrome.ask('resume', { page: wrong })).status, 401);
  assert.equal(await from({}), 429, 'wrong ones count with the wrong pairing codes');
  chrome.cookie = cookie;
  assert.equal(await from({}), 200, 'and never hold up the right one');
  assert.equal((await chrome.ask('resume', { page, more: 1 })).status, 400);
});

test('a session or a paired device cannot make one; the admin token pasted in a page can; a program gets none', async (t) => {
  const at = await nerv(folder(t));
  const chrome = new Browser(at);
  const session = await chrome.open();
  const thief = new Browser(at);
  const ask = (bearer: string, more = {}) =>
    thief.ask('remember', { page: '' }, { authorization: 'Bearer ' + bearer, ...more });
  assert.equal((await ask(session)).status, 403, '12 hours do not become 30 days');
  assert.equal((await ask('x'.repeat(32))).status, 401);
  assert.equal((await ask(ADMIN, { origin: 'https://example.com' })).status, 403);
  assert.equal((await listed(at)).length, 1);
  assert.equal((await ask(ADMIN)).status, 201);
  assert.equal((await thief.resume()).status, 200);

  const { code } = (await api(at, ADMIN, 'session/codes', 'POST')).value;
  const program = new Browser(at);
  assert.equal((await program.ask('exchange', { code })).value.page, undefined, 'it did not ask for it');
  assert.equal(program.cookie, '');
  assert.equal((await listed(at)).length, 2);
});

test('a full list gives the place of the browser unused the longest', async (t) => {
  let now = Date.now();
  const at = await nerv(folder(t), () => now);
  const all: Browser[] = [];
  const sessions: string[] = [];
  for (let i = 0; i < 21; i++) {
    now += 2 * 3600_000;
    all.push(new Browser(at));
    sessions.push(await all[i]!.open());
    now += 3600_000;
    if (i === 1) assert.equal((await all[0]!.resume()).status, 200);
  }
  assert.equal((await listed(at)).length, 20);
  assert.equal((await api(at, sessions[1]!)).status, 401, 'no session goes on that the list does not show');
  assert.equal((await api(at, sessions[2]!)).status, 200);
  assert.equal((await all[1]!.resume()).status, 401);
  assert.equal((await all[0]!.resume()).status, 200);
});

// The page's side.

function storage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
type Say = (path: string, body: Record<string, unknown>, bearer: string) => [number, unknown] | Error;
/** A tab of one browser: `shared` is what its tabs have in common. */
function tab(shared: ReturnType<typeof storage>, say: Say, over: Partial<SessionDeps> = {}) {
  const asked: string[] = [];
  const own = storage();
  const session = new Session({
    fetch: async (input, init) => {
      const path = String(input).replace('/api/', '');
      asked.push(path);
      const bearer = (init?.headers as Record<string, string>)['Authorization']?.slice(7) ?? '';
      const said = say(path, init?.body ? JSON.parse(String(init.body)) : {}, bearer);
      if (said instanceof Error) throw said;
      return new Response(JSON.stringify(said[1]), { status: said[0] });
    },
    appStorage: () => shared,
    tabStorage: () => own,
    installed: false,
    userAgent: CHROME,
    pause: async () => {},
    ...over,
  });
  return { session, asked, own };
}
const HALF = 'c'.repeat(32);

test('a new tab waits for its session without a box, and asks nothing when the browser is not signed in', async () => {
  const shared = storage();
  const cold = tab(shared, () => [500, {}]);
  await cold.session.start(null);
  assert.deepEqual([cold.asked, cold.session.resuming(), cold.session.token()], [[], false, '']);

  const { session } = tab(shared, (path, body) =>
    path === 'session/exchange' ? [200, { token: 's1', page: HALF }] : [200, { token: 's2', got: body }],
  );
  await session.start('f'.repeat(32));
  assert.equal(shared.map.get('nerv.browser'), HALF);
  assert.ok(![...shared.map.values()].includes('s1'), 'the session itself stays in the tab');

  const next = tab(shared, (path, body) =>
    path === 'session/resume' && body.page === HALF ? [200, { token: 's2' }] : [500, {}],
  );
  const started = next.session.start(null);
  assert.equal(next.session.resuming(), true, 'the box waits');
  await started;
  assert.deepEqual([next.session.token(), next.session.resuming(), next.session.memoryOnly()], ['s2', false, false]);
  assert.match(next.own.map.get('nerv.session')!, /s2/);
});

test('a session that ends is followed by the next one, and what was asked is asked once more with it', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  let live = 's1';
  const { session, asked } = tab(shared, (path, _body, bearer) => {
    if (path === 'session/resume') return [200, { token: live }];
    return bearer === live ? [200, { ok: bearer }] : [401, {}];
  });
  await session.start(null);
  live = 's2';
  let ended = 0;
  session.onSignOut(() => ended++);
  assert.deepEqual(await Promise.all([session.request('a'), session.request('b', { method: 'POST' })]), [
    { ok: 's2' },
    { ok: 's2' },
  ]);
  assert.equal(asked.filter((p) => p === 'session/resume').length, 2, 'once at the start, once for both');
  assert.equal(ended, 0);
});

test('a browser that was revoked is asked to sign in, and forgets its half; a NERV that does not answer ends nothing', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  const revoked = tab(shared, () => [401, {}]);
  await revoked.session.start(null);
  assert.deepEqual([revoked.session.token(), shared.map.has('nerv.browser')], ['', false]);

  shared.setItem('nerv.browser', HALF);
  let tries = 0;
  const away = tab(shared, () => (++tries < 4 ? new TypeError('invented') : [200, { token: 's9' }]));
  await away.session.start(null);
  assert.deepEqual([away.session.token(), away.session.startFailure(), tries], ['s9', null, 4], 'it goes on asking');

  tries = 0;
  const later = tab(shared, (path) =>
    path !== 'session/resume' ? [401, {}] : ++tries === 1 ? [200, { token: 's1' }] : new TypeError('invented'),
  );
  await later.session.start(null);
  await assert.rejects(later.session.request('a'), { status: 0 });
  assert.equal(later.session.token(), 's1', 'still signed in');
});

test('Sign out ends the browser: the half goes, the base is told, the others hear it, and nothing brings it back', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  const told: unknown[] = [];
  const { session, own } = tab(shared, (path, body, bearer) => {
    if (path === 'session/end') told.push([body, bearer]);
    return path === 'session/resume' ? [200, { token: 's1' }] : [200, {}];
  });
  await session.start(null);
  const heard: string[] = [];
  session.onSignOut((by) => heard.push(by));
  await session.signOut();
  assert.deepEqual(told, [[{ page: HALF }, 's1']]);
  assert.deepEqual([session.token(), session.ended(), own.map.size, shared.map.size, heard], ['', '', 0, 0, ['owner']]);

  // A tab that was still asking when another one signed out stays signed out.
  shared.setItem('nerv.browser', HALF);
  let answer = () => {};
  const slow = tab(shared, () => [200, {}], {
    fetch: () => new Promise((done) => (answer = () => done(new Response(JSON.stringify({ token: 's3' }))))),
  });
  const started = slow.session.start(null);
  shared.removeItem('nerv.browser');
  answer();
  await started;
  assert.equal(slow.session.token(), '');
});

test('Sign out in a tab whose 12 hours are over ends the browser at the base too', async () => {
  const shared = storage();
  shared.setItem('nerv.browser', HALF);
  const ended: string[] = [];
  let live = 's1';
  const { session } = tab(shared, (path, body, bearer) => {
    if (path === 'session/resume') return body.page === HALF ? [200, { token: live }] : [401, {}];
    if (bearer !== live) return [401, {}];
    if (path === 'session/end') ended.push(bearer);
    return [200, {}];
  });
  await session.start(null);
  live = 's2';
  await session.signOut();
  assert.deepEqual([ended, session.token(), shared.map.size], [['s2'], '', 0]);
});

test('the pasted admin token signs the browser in without being stored; a paired device keeps its own way', async () => {
  const shared = storage();
  const { session, own } = tab(shared, (path, _body, bearer) =>
    path === 'session/remember' && bearer === ADMIN ? [201, { page: HALF }] : [401, {}],
  );
  await session.signIn(ADMIN);
  await session.remember();
  assert.equal(shared.map.get('nerv.browser'), HALF);
  assert.ok(![...shared.map.values(), ...own.map.values()].some((v) => v.includes(ADMIN)));

  shared.setItem('nerv.device', 'd'.repeat(64));
  const phone = tab(shared, () => [401, {}], { installed: true });
  await phone.session.start(null);
  assert.equal(phone.session.token(), 'd'.repeat(64));
  await assert.rejects(phone.session.request('a'), { status: 401 });
  assert.deepEqual(phone.asked, ['a'], 'a refused device does not turn into a browser');
});

test('nerv devices names the signed-in browsers beside the paired devices, each with its end', () => {
  const one = (id: string, name: string, days: number) => ({
    id,
    name,
    created: 0,
    lastUse: 0,
    expires: days * 86_400_000,
  });
  const both = formatDevices([one('d1', 'Phone', 90)], 60_000, [one('b1', 'Safari on a Mac', 30)]);
  assert.match(both, /1 paired device \(each lapses after 90 days unused\):\n {2}Phone · d1 · paired 1970-01-01/);
  assert.match(
    both,
    /1 signed-in browser \(each lapses after 30 days unused\):\n {2}Safari on a Mac · b1 · signed in 1970-01-01 · last used 1 min ago · lapses 1970-01-31/,
  );
  assert.doesNotMatch(formatDevices([], 0, [one('b1', 'Firefox', 30)]), /paired device/);
});
