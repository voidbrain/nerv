// F-174-T73: a terminal without the guard opens, and is typed in, only from a page on the base's own Mac with the owner
// signed in. The service checks it, whatever a page says; each refused caller has its own test. Invented names only.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { openStore } from './fixtures/open-terminals.ts';
import { until } from './fixtures/terminal-host.ts';
import { confirmAtMac, OWNER_CONFIRM_HELPER } from '../src/owner-confirm.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { listOpenTerminals, saveOpenTerminal, terminalLayoutSchema } from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen } from '../src/terminal-ledger.ts';
import type { TerminalList } from '../src/terminal-view.ts';
import { Terminals, type HostEvent, type HostRequest, type JoinedTerminal } from '../src/terminals.ts';

type Answer = TerminalList & { id: string; code: string; token: string; ticket: string; key: string; error: string };
type Headers = Record<string, string>;
const TOKEN = 't'.repeat(32);
const TAILNET = 'base-one.invented.ts.net';
const CODE = '4821';
const BARE = { folder: 'relay', unguarded: true, code: CODE };
/** What `tailscale serve` adds to a request that it passes on to 127.0.0.1. */
const PROXIED = { 'x-forwarded-for': '100.64.0.9', 'x-forwarded-proto': 'https' };

async function base(t: TestContext, options: Partial<ConstructorParameters<typeof Terminals>[0]> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-unguarded-')));
  const store = new Store(':memory:', undefined, { home });
  const asked: HostRequest[] = [];
  /** What the person at the Mac was asked, and what they answer. */
  const person = { asked: [] as { folder: string; code: string; what: string }[], says: async () => true };
  const terminals = new Terminals({
    confirm: async (ask) => {
      person.asked.push(ask);
      return person.says();
    },
    folders: () => [
      { id: 'home', label: '~', path: home },
      { id: 'relay', label: 'relay', path: home, readOnly: true },
    ],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    startHost: (hear: (e: HostEvent) => void) => ({
      send: (m) => {
        asked.push(m);
        if (m.type === 'open') queueMicrotask(() => hear({ type: 'opened', id: m.id }));
        if (m.type === 'input') queueMicrotask(() => hear({ type: 'data', id: m.id, data: m.data }));
        if (m.type === 'close') queueMicrotask(() => hear({ type: 'exit', id: m.id, code: 0 }));
      },
      stop: async () => hear({ type: 'gone' }),
    }),
    guard: (command) => ['guard', ...command],
    hasProgram: () => true,
    env: { SHELL: '/bin/sh', PATH: '/usr/bin', HOME: home },
    ...options,
  });
  const server = makeServer(store, TOKEN, { terminals, hostNames: async () => [TAILNET] });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  /** `node:http`, since fetch lets nobody set the Host. */
  const call = (method: string, path: string, bearer: string, value?: unknown, headers: Headers = {}) =>
    new Promise<{ status: number; body: Answer }>((done, fail) => {
      const own = { host: at, origin: `http://${at}`, ...headers };
      const sent = Object.fromEntries(Object.entries(own).filter(([, v]) => v !== ''));
      const req = request(
        {
          host: '127.0.0.1',
          port: at.split(':')[1],
          method,
          path,
          headers: { ...sent, 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
        },
        (res) => {
          let text = '';
          res.on('data', (d) => (text += String(d)));
          res.on('end', () => done({ status: res.statusCode!, body: JSON.parse(text) as Answer }));
        },
      );
      req.on('error', fail);
      req.end(value === undefined ? undefined : JSON.stringify(value));
    });
  const { code } = (await call('POST', '/api/session/codes', TOKEN)).body;
  const session = (await call('POST', '/api/session/exchange', '', { code })).body.token;
  const connect = (ticket: string, headers: Headers = {}) =>
    new Promise<number | WebSocket>((done) => {
      const client = new WebSocket(`ws://${at}/terminal?ticket=${ticket}`, {
        headers: { origin: `http://${at}`, ...headers },
      });
      client.once('open', () => done(client));
      client.once('unexpected-response', (_req, res) => {
        res.resume();
        done(res.statusCode!);
      });
      client.on('error', () => {});
      t.after(() => client.terminate());
    });
  const opened = () => asked.filter((m) => m.type === 'open');
  const pair = async () => {
    const { code: pairing } = (await call('POST', '/api/device/codes', session)).body;
    return (await call('POST', '/api/device/pair', '', { code: pairing, name: 'Phone' })).body.token;
  };
  return { home, store, terminals, asked, person, at, call, session, connect, opened, pair };
}

test('the owner on the Mac itself opens one without the guard; every other stays inside it', async (t) => {
  const b = await base(t, {
    mains: { mains: async () => new Map([['relay', 'a']]), moved: async (before) => [...before.keys()] },
  });
  const bare = await b.call('POST', '/api/terminals', b.session, BARE);
  assert.equal(bare.status, 201);
  assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 201);
  const [first, second] = b.opened();
  assert.ok(first?.type === 'open' && second?.type === 'open');
  assert.deepEqual(first.command, ['/bin/sh', '-l'], 'no guard around it');
  assert.equal(first.env.AGY_ENABLE_SHARED_SERVER, undefined, 'none of the settings that go with the guard');
  assert.equal(first.env.GIT_CONFIG_COUNT, undefined);
  assert.deepEqual(second.command, ['guard', '/bin/sh', '-l'], 'the next one is guarded again: the choice is not kept');
  assert.equal(second.env.AGY_ENABLE_SHARED_SERVER, '0');

  const list = (await b.call('GET', '/api/terminals', b.session)).body;
  assert.equal(list.mayUnguard, true);
  assert.deepEqual(
    list.terminals.map((x) => x.unguarded),
    [true, undefined],
  );
  const { id, key } = bare.body;
  const { ticket } = (await b.call('POST', `/api/terminals/${id}/ticket`, b.session, { key })).body;
  const client = await b.connect(ticket);
  assert.ok(client instanceof WebSocket);
  client.send(Buffer.from('nerv'));
  await until(() => b.asked.some((m) => m.type === 'input' && String(m.data) === 'nerv'), 'typed');

  const sorties = b.store.ledger.sorties(5) as { id: string }[];
  const marked = sorties.filter((s) => JSON.stringify(b.store.ledger.events(s.id)).includes('"unguarded":true'));
  assert.equal(marked.length, 1, 'the ledger marks that one only');
  assert.ok(JSON.stringify(sorties).includes('Terminal without the guard: relay'));

  // `git pull` in a primary checkout is what it is for, so it warns of no moved branch.
  await b.call('DELETE', `/api/terminals/${bare.body.id}`, b.session);
  await until(async () => (await b.terminals.list()).terminals.length === 1, 'ended');
  assert.deepEqual((await b.terminals.list()).mainMoved, []);
});

test('a paired phone opens none, also on the Mac itself, and cannot type in one', async (t) => {
  const b = await base(t);
  const phone = await b.pair();
  assert.equal((await b.call('POST', '/api/terminals', phone, BARE)).status, 403);
  assert.equal(b.opened().length, 0);
  const { id, key } = (await b.call('POST', '/api/terminals', b.session, BARE)).body;
  assert.equal((await b.call('POST', `/api/terminals/${id}/ticket`, phone, { key })).status, 403);
  assert.equal((await b.call('POST', `/api/terminals/${id}/confirm`, phone, { code: CODE })).status, 403);
  assert.equal(b.person.asked.length, 1, 'no dialog for a phone');
  assert.equal(
    (await b.call('POST', `/api/terminals/${id}/drop`, phone, { name: 'a', size: 1, modified: 1 })).status,
    403,
  );
  const list = (await b.call('GET', '/api/terminals', phone)).body;
  assert.equal(list.mayUnguard, undefined);
  assert.equal(list.terminals[0]!.elsewhere, true, 'it is named, for Close only');
  assert.equal((await b.call('DELETE', `/api/terminals/${id}`, phone)).status, 200, 'ending one is always allowed');
});

test('a page that is open elsewhere, on another base say, opens none and cannot type in one', async (t) => {
  const b = await base(t);
  const { id, key } = (await b.call('POST', '/api/terminals', b.session, BARE)).body;
  for (const [what, headers] of [
    ['the address of the tailnet', { host: TAILNET, origin: `https://${TAILNET}`, ...PROXIED }],
    ['the address of the tailnet, no other mark', { host: TAILNET, origin: `https://${TAILNET}` }],
    ['a proxy that keeps the Host', PROXIED],
    ['another proxy', { via: '1.1 invented' }],
    ['a network address', { host: '100.64.0.9', origin: 'http://100.64.0.9' }],
    ["another base's page", { origin: 'https://base-two.invented.ts.net' }],
    ['no page', { origin: '' }],
  ] as [string, Headers][]) {
    assert.equal((await b.call('POST', '/api/terminals', b.session, BARE, headers)).status, 403, what);
    assert.equal((await b.call('POST', `/api/terminals/${id}/ticket`, b.session, { key }, headers)).status, 403, what);
    const again = await b.call('POST', `/api/terminals/${id}/confirm`, b.session, { code: CODE }, headers);
    assert.equal(again.status, 403, what);
    const remote = await b.call('POST', `/api/terminals/${id}/drop`, b.session, { path: '/a' }, headers);
    assert.equal(remote.status, 403, what);
  }
  assert.equal(b.opened().length, 1);
  assert.equal(b.person.asked.length, 1, 'no dialog for them');
  // A ticket made on the Mac is worth nothing elsewhere.
  for (const headers of [PROXIED, { host: TAILNET, origin: `https://${TAILNET}` }] as Headers[]) {
    const { ticket } = (await b.call('POST', `/api/terminals/${id}/ticket`, b.session, { key })).body;
    assert.equal(await b.connect(ticket, headers), 401);
  }
  const away = { host: TAILNET, origin: `https://${TAILNET}`, ...PROXIED };
  const list = (await b.call('GET', '/api/terminals', b.session, undefined, away)).body;
  assert.equal(list.mayUnguard, undefined);
  assert.equal(list.terminals[0]!.elsewhere, true);
  assert.equal(
    (await b.call('POST', '/api/terminals', b.session, { folder: 'home' }, away)).status,
    201,
    'a guarded one',
  );
});

test('a coding job, or a program with the admin token, opens none and cannot type in one', async (t) => {
  const b = await base(t);
  const { id, key } = (await b.call('POST', '/api/terminals', b.session, BARE)).body;
  for (const [bearer, status] of [
    [TOKEN, 403],
    ['x'.repeat(64), 401],
  ] as const) {
    assert.equal((await b.call('POST', '/api/terminals', bearer, BARE)).status, status);
    assert.equal((await b.call('POST', `/api/terminals/${id}/ticket`, bearer, { key })).status, status);
    assert.equal((await b.call('POST', `/api/terminals/${id}/confirm`, bearer, { code: CODE })).status, status);
  }
  assert.equal(b.opened().length, 1);
});

test('a model cannot propose one', async (t) => {
  const b = await base(t);
  const sortieId = b.store.ledger.openSortie('misato', 'a terminal please', 'trusted');
  const args = { folder: b.home, device: 'dashboard', unguarded: true };
  await assert.rejects(
    async () => b.store.runAction(sortieId, { tool: 'terminal.open', args, stage: 'production' }),
    /no tool by that name|only from/,
  );
  assert.equal(b.opened().length, 0);
});

test('only the plain word true asks for it, and no launch button opens without the guard', async (t) => {
  const b = await base(t);
  for (const value of [
    { ...BARE, unguarded: 'true' },
    { ...BARE, unguarded: 1 },
    { ...BARE, unguarded: false },
    { ...BARE, agent: 'claude' },
    { ...BARE, agent: 'codex' },
    { ...BARE, host: 'studio' },
    { ...BARE, within: 'docs' },
    { folder: 'relay', unguarded: true },
    { ...BARE, code: '48' },
    { folder: 'relay', code: CODE },
  ])
    assert.equal((await b.call('POST', '/api/terminals', b.session, value)).status, 400, JSON.stringify(value));
  assert.equal(b.opened().length, 0);
  assert.equal(b.person.asked.length, 0);
});

// The person at the Mac says yes to each opening and each showing.
test('each one is confirmed by the person at the Mac, who sees its folder and the code of the page', async (t) => {
  const b = await base(t);
  b.person.says = async () => false;
  const refused = await b.call('POST', '/api/terminals', b.session, BARE);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /not confirmed at the Mac/);
  b.person.says = async () => Promise.reject(new Error('no dialog'));
  assert.equal((await b.call('POST', '/api/terminals', b.session, BARE)).status, 409);
  assert.equal(b.opened().length, 0);
  assert.equal((b.store.ledger.sorties(5) as unknown[]).length, 0);
  assert.deepEqual(b.person.asked[0], { folder: 'relay', code: CODE, what: 'open' });
  assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 201);
  assert.equal(b.person.asked.length, 2, 'a guarded one asks nobody');
});

test('one that is open is shown only to the page that opened it, or after a new yes', async (t) => {
  const b = await base(t);
  const { id, key } = (await b.call('POST', '/api/terminals', b.session, BARE)).body;
  const list = JSON.stringify((await b.call('GET', '/api/terminals', b.session)).body);
  assert.ok(key && !list.includes(key), 'the list does not tell the key');
  for (const value of [undefined, {}, { key: 'x' }, { key: 7 }])
    assert.equal((await b.call('POST', `/api/terminals/${id}/ticket`, b.session, value)).status, 409);
  b.person.says = async () => false;
  assert.equal((await b.call('POST', `/api/terminals/${id}/confirm`, b.session, { code: CODE })).status, 409);
  assert.equal((await b.call('POST', `/api/terminals/${id}/confirm`, b.session, {})).status, 400);
  b.person.says = async () => true;
  const again = await b.call('POST', `/api/terminals/${id}/confirm`, b.session, { code: '0077' });
  assert.equal(again.status, 200);
  assert.deepEqual(b.person.asked.at(-1), { folder: 'relay', code: '0077', what: 'show' });
  for (const one of [key, again.body.key])
    assert.equal((await b.call('POST', `/api/terminals/${id}/ticket`, b.session, { key: one })).status, 200);
  const guarded = (await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).body;
  assert.equal(guarded.key, undefined);
  assert.equal((await b.call('POST', `/api/terminals/${guarded.id}/confirm`, b.session, { code: CODE })).status, 404);
});

test('one question at a time, and none opens when NERV stops meanwhile', async (t) => {
  const b = await base(t);
  let answer = (_yes: boolean) => {};
  b.person.says = () => new Promise<boolean>((done) => (answer = done));
  const first = b.call('POST', '/api/terminals', b.session, BARE);
  await until(() => b.person.asked.length === 1, 'asked');
  assert.equal((await b.call('POST', '/api/terminals', b.session, BARE)).status, 409);
  assert.equal(b.person.asked.length, 1);
  await b.terminals.stop();
  answer(true);
  assert.equal((await first).status, 503);
  assert.equal(b.opened().length, 0);
});

test('a base that cannot ask the person at it opens none', async (t) => {
  const b = await base(t, { confirm: undefined });
  assert.equal((await b.call('POST', '/api/terminals', b.session, BARE)).status, 503);
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.mayUnguard, undefined);
});

test('the question of macOS: only its own yes counts', async () => {
  const seen: string[][] = [];
  const says = (stdout: string, status = 0) =>
    confirmAtMac('en', async (args) => {
      seen.push([...args]);
      return { status, stdout, stderr: '' };
    })({ folder: '~/relay', code: CODE, what: 'open' });
  assert.equal(await says('{"ok":true}'), true);
  assert.equal(await says('{"ok":false}'), false);
  assert.equal(await says('{"ok":"true"}'), false);
  await assert.rejects(says('{"ok":true}', 1));
  await assert.rejects(says(''));
  assert.match(seen[0]![1]!, /without the guard.*~\/relay.*4821/);
});

// No dialog: macOS is told to ask nobody, and says no by itself.
test('macOS answers the real question', { skip: process.platform !== 'darwin' }, async () => {
  const { stdout } = await promisify(execFile)('/usr/bin/osascript', [
    '-l',
    'JavaScript',
    OWNER_CONFIRM_HELPER,
    'confirm',
    JSON.stringify({ reason: 'test', silent: true }),
  ]);
  const answer = JSON.parse(stdout) as { ok: boolean; why: string };
  assert.equal(answer.ok, false);
  assert.match(answer.why, /^(away|-\d+)$/);
});

test('where terminals are off, one without the guard is off too', async (t) => {
  const b = await base(t, { guard: undefined });
  assert.equal((await b.call('POST', '/api/terminals', b.session, BARE)).status, 503);
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.mayUnguard, undefined);
});

test('the mark is in the database, also in one from before it', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE terminal_open (id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL, folder TEXT NOT NULL,
    device TEXT NOT NULL, started TEXT NOT NULL, mains TEXT NOT NULL, label TEXT NOT NULL, ended INTEGER NOT NULL DEFAULT 0)`);
  terminalLayoutSchema(db);
  terminalLayoutSchema(db);
  const entry = { sortieId: 's', folder: '/x', device: 'dashboard', started: '2026-12-27', mains: {}, label: 'x' };
  saveOpenTerminal(db, { ...entry, id: '00000000-0000-4000-8000-00000000000a', unguarded: true });
  saveOpenTerminal(db, { ...entry, id: '00000000-0000-4000-8000-00000000000b' });
  assert.deepEqual(
    listOpenTerminals(db).map((x) => x.unguarded),
    [true, undefined],
  );
  db.close();
});

test('after a restart of NERV it is still marked, and still closed to other devices', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  // A host that goes on without the service, as the launchd job does, and says nothing of the guard itself.
  const held: JoinedTerminal[] = [];
  const make = () =>
    new Terminals({
      confirm: async () => true,
      folders: () => [{ id: 'home', label: '~', path: tmpdir() }],
      record: {
        open: async (x) => recordTerminalOpen(store.ledger, x),
        close: async (x) => recordTerminalClosed(store, x),
      },
      lasting: true,
      open: openStore(store.db),
      guard: (command) => ['guard', ...command],
      startHost: (hear) => ({
        send: (m) => {
          if (m.type !== 'open') return;
          held.push({ id: m.id, note: m.note!, cols: 80, rows: 24, front: 'sh', bytesIn: 0, bytesOut: 0, open: true });
          queueMicrotask(() => hear({ type: 'opened', id: m.id }));
        },
        joinExisting: async () => {
          hear({ type: 'joined', instance: 'one', terminals: held });
          return true;
        },
        leave: async () => {},
        stop: async () => {},
      }),
    });
  const before = make();
  await before.join();
  const { id, key } = await before.open({ folder: 'home', unguarded: true, code: CODE }, 'dashboard', true);
  await before.leave();
  const after = make();
  await after.join();
  assert.equal((await after.list(true)).terminals[0]!.unguarded, true);
  assert.throws(() => after.ticket(id, 'session-1'), /on the Mac itself/);
  assert.throws(() => after.ticket(id, 'session-1', true, key), /confirm/i, 'the yes of before is over');
  const again = await after.confirm(id, { code: CODE }, true);
  assert.ok(after.ticket(id, 'session-1', true, again.key).ticket);
  await after.leave();
});
