import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { WebSocket } from 'ws';
import { DEVICE_IDLE_MS, DeviceBook } from '../src/device-book.ts';
import { filesApart } from '../src/files.ts';
import { makeServer } from '../src/server.ts';
import { validateParams } from '../src/rpc.ts';
import { Store } from '../src/store.ts';
import { TERMINAL_AGENTS } from '../src/terminal-agents.ts';
import { GUARDED_GIT } from '../src/terminal-guard.ts';
import {
  MAX_WINDOWS,
  changeSavedWindow,
  readTerminalLayout,
  saveTerminalLayout,
  usedCommands,
  useCommand,
} from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen } from '../src/terminal-ledger.ts';
import type { SavedWindow, TerminalList } from '../src/terminal-view.ts';
import {
  KEEP_BYTES,
  MAX_TERMINALS,
  terminalEnv,
  terminalFolders,
  Terminals,
  type HostEvent,
  type HostRequest,
} from '../src/terminals.ts';
import { setup } from './fixtures/watch-runtime.ts';

/** What the routes used here answer; each test reads the fields its route has. */
interface Answer {
  error: string;
  code: string;
  token: string;
  id: string;
  ticket: string;
  expiresInMs: number;
  off: string | null;
  max: number;
  folders: { id: string; label: string; readOnly?: true }[];
  mainMoved: string[];
  terminals: TerminalList['terminals'];
  devices: { id: string }[];
  windows: SavedWindow[];
  agents: TerminalList['agents'];
  found: { label: string; text: string }[];
  partial: boolean;
  unsafe: boolean;
}

const TOKEN = 't'.repeat(32);
const SECRET = 'invented-secret-word';

/** A stand-in for the terminal host: it echoes input, and the test ends terminals or the host itself. */
class FakeHost {
  readonly asked: HostRequest[] = [];
  stopped = false;
  private hear: (e: HostEvent) => void = () => {};
  readonly start = (hear: (e: HostEvent) => void) => {
    this.hear = hear;
    return {
      send: (m: HostRequest) => {
        this.asked.push(m);
        if (m.type === 'open') this.say({ type: 'opened', id: m.id });
        if (m.type === 'input') this.say({ type: 'data', id: m.id, data: m.data });
        if (m.type === 'close') this.say({ type: 'exit', id: m.id, code: 0 });
      },
      stop: async () => {
        this.stopped = true;
        this.say({ type: 'gone' });
      },
    };
  };
  say(e: HostEvent) {
    queueMicrotask(() => this.hear(e));
  }
}

async function base(t: TestContext, options: Partial<ConstructorParameters<typeof Terminals>[0]> = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-terminals-')));
  const store = new Store(':memory:', undefined, { home });
  const host = new FakeHost();
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: 'Home', path: home }],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    layouts: {
      read: async (device, of) => readTerminalLayout(store.db, device, of),
      save: async (device, windows, screens) => saveTerminalLayout(store.db, device, windows, screens),
      change: async (device, id, as) => changeSavedWindow(store.db, device, id, as),
    },
    commands: { used: async () => usedCommands(store.db), use: async (line) => useCommand(store.db, line) },
    startHost: host.start,
    guard: (command) => ['guard', ...command],
    ...options,
  });
  const attacks: string[] = [];
  const server = makeServer(store, TOKEN, { terminals, onAttack: (d) => attacks.push(d) });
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
  const call = async (method: string, path: string, bearer: string, value?: unknown) => {
    const r = await fetch(`http://${at}${path}`, {
      method,
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    return { status: r.status, body: (await r.json()) as Answer };
  };
  const { code } = (await call('POST', '/api/session/codes', TOKEN)).body;
  const session = (await call('POST', '/api/session/exchange', '', { code })).body.token;
  const open = async () => (await call('POST', '/api/terminals', session, { folder: 'home' })).body.id;
  const ticket = async (id: string) => (await call('POST', `/api/terminals/${id}/ticket`, session)).body.ticket;
  /** Opens the socket; resolves with the status of a refusal, or the client and what it received. */
  const connect = (query: string, headers: Record<string, string> = { origin: `http://${at}` }) =>
    new Promise<{ status: number } | { client: WebSocket; out: () => string; text: string[] }>((done, fail) => {
      const client = new WebSocket(`ws://${at}/terminal${query}`, { headers });
      let out = '';
      const text: string[] = [];
      client.on('message', (d, binary) => (binary ? (out += String(d)) : text.push(String(d))));
      client.once('open', () => done({ client, out: () => out, text }));
      client.once('unexpected-response', (_req, res) => {
        res.resume();
        done({ status: res.statusCode! });
      });
      client.on('error', (e) => (/Unexpected server response/.test(e.message) ? undefined : fail(e)));
      t.after(() => client.terminate());
    });
  return { home, store, host, terminals, attacks, server, at, call, session, open, ticket, connect };
}
const until = async (ok: () => boolean) => {
  const end = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out.');
    await new Promise((done) => setTimeout(done, 5));
  }
};
const joined = async (b: Awaited<ReturnType<typeof base>>, id: string) => {
  const r = await b.connect('?ticket=' + (await b.ticket(id)));
  assert.ok('client' in r, 'the socket opens');
  return r;
};

test('only the signed-in owner uses terminals: not the admin token or nobody', async (t) => {
  const b = await base(t);
  const id = await b.open();
  for (const [who, bearer, status] of [
    ['the admin token', TOKEN, 403],
    ['nobody', 'x'.repeat(64), 401],
  ] as const)
    for (const [method, path, value] of [
      ['GET', '/api/terminals'],
      ['POST', '/api/terminals', { folder: 'home' }],
      ['POST', `/api/terminals/${id}/ticket`],
      ['DELETE', `/api/terminals/${id}`],
    ] as const)
      assert.equal((await b.call(method, path, bearer, value)).status, status, `${who}: ${method} ${path}`);
  assert.equal(b.host.asked.filter((m) => m.type === 'open').length, 1, 'only the session opened one');
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.terminals.length, 1);
});

// Owner 2026-12-22 (F-174-T28): "4 type".
test('a paired phone may type, through the same ticket, until it is removed', async (t) => {
  const b = await base(t);
  const { code } = (await b.call('POST', '/api/device/codes', b.session)).body;
  const paired = await b.call('POST', '/api/device/pair', '', { code, name: 'Phone' });
  const device = paired.body.token;
  assert.ok(device, 'the phone is paired');
  const opened = await b.call('POST', '/api/terminals', device, { folder: 'home' });
  assert.equal(opened.status, 201);
  const { ticket } = (await b.call('POST', `/api/terminals/${opened.body.id}/ticket`, device)).body;
  const r = await b.connect('?ticket=' + ticket);
  assert.ok('client' in r);
  // F-174-T72: it ends the terminals one by one, never all of them at once.
  assert.equal((await b.call('POST', '/api/terminals/end', device)).status, 403);
  r.client.send(Buffer.from('ls'));
  await until(() => r.out() === 'ls');
  const [sortie] = b.store.ledger.sorties(1) as { id: string }[];
  assert.ok(JSON.stringify(b.store.ledger.events(sortie!.id)).includes('Phone'), 'the ledger names the device');
  const closed = new Promise<number>((done) => r.client.once('close', done));
  const { devices } = (await b.call('GET', '/api/devices', b.session)).body;
  assert.equal((await b.call('DELETE', `/api/devices/${devices[0]!.id}`, b.session)).status, 200);
  r.client.send(Buffer.from('rm'));
  assert.equal(await closed, 4401);
  assert.ok(!b.host.asked.some((m) => m.type === 'input' && String(m.data) === 'rm'));
});

test('a terminal opens in a listed folder only, and malformed requests are refused', async (t) => {
  const b = await base(t);
  for (const value of [
    {},
    { folder: 'nope' },
    { folder: b.home },
    { folder: ['home'] },
    { folder: 'home', shell: '/bin/sh' },
    { folder: 'home', cols: 1 },
    { folder: 'home', cols: 80, rows: 9999 },
    { folder: 'home', cols: '80', rows: 24 },
  ])
    assert.equal((await b.call('POST', '/api/terminals', b.session, value)).status, 400, JSON.stringify(value));
  assert.equal((await b.call('POST', '/api/terminals/none/ticket', b.session)).status, 404);
  assert.equal(b.host.asked.length, 0, 'nothing reached the terminal host');
});

test('a ticket works once, for 30 seconds, for its own terminal', async (t) => {
  let now = 1_000_000;
  const b = await base(t, { clock: () => now });
  const id = await b.open();
  const first = await b.ticket(id);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.ok('client' in (await b.connect('?ticket=' + first)));
  assert.deepEqual(await b.connect('?ticket=' + first), { status: 401 }, 'used');
  const late = await b.ticket(id);
  now += 30_001;
  assert.deepEqual(await b.connect('?ticket=' + late), { status: 401 }, 'expired');
  for (const query of ['', '?ticket=', '?ticket=' + 'a'.repeat(43), '?ticket=' + first + '&x=1'])
    assert.deepEqual(await b.connect(query), { status: 401 }, query);
});

test("the socket takes only this base's own page: another origin, none, or a foreign host is refused", async (t) => {
  const b = await base(t);
  const id = await b.open();
  for (const headers of [
    { origin: 'https://elsewhere.example' },
    { origin: 'null' },
    { origin: `https://${b.at}.elsewhere.example` },
    { origin: 'http://127.0.0.1:1' },
    {},
    { origin: 'http://elsewhere.example', host: 'elsewhere.example' },
  ] as Record<string, string>[])
    assert.deepEqual(
      await b.connect('?ticket=' + (await b.ticket(id)), headers),
      { status: 401 },
      JSON.stringify(headers),
    );
  assert.ok(b.attacks.length >= 3, 'a foreign page is an attack signal');
  assert.ok(!b.attacks.some((a) => a.includes('ticket=')), 'and never carries the ticket');
  assert.ok('client' in (await joined(b, id)), 'the own page still gets in');
});

test('typed bytes reach the shell, output reaches the page, and a reload sees the last 256 KB', async (t) => {
  const b = await base(t);
  const id = await b.open();
  const one = await joined(b, id);
  one.client.send(Buffer.from('caffè\r'));
  await until(() => one.out() === 'caffè\r');
  one.client.send(JSON.stringify({ cols: 100, rows: 30 }));
  await until(() => b.host.asked.some((m) => m.type === 'resize' && m.cols === 100 && m.rows === 30));
  one.client.close();
  b.host.say({ type: 'data', id, data: Buffer.alloc(KEEP_BYTES, 'x') });
  b.host.say({ type: 'data', id, data: Buffer.from('end') });
  await new Promise((done) => setTimeout(done, 20));
  const two = await joined(b, id);
  await until(() => two.out().endsWith('end'));
  assert.equal(two.out().length, KEEP_BYTES);
  assert.ok(!two.out().includes('caff'), 'older output is gone');
});

test('a joining viewer that knows drawn gets each kept run with its size, then drawn null, then live output', async (t) => {
  const b = await base(t);
  const watchFrames = async (id: string, drawn: boolean) => {
    const { ticket } = (
      await b.call('POST', `/api/terminals/${id}/ticket`, b.session, drawn ? { drawn: true } : undefined)
    ).body;
    const frames: string[] = [];
    const client = new WebSocket(`ws://${b.at}/terminal?ticket=${ticket}`, {
      headers: { origin: `http://${b.at}` },
    });
    t.after(() => client.terminate());
    client.on('message', (d, binary) => frames.push(binary ? `bin:${String(d)}` : String(d)));
    await until(() => frames.includes('{"live":true}'));
    return { client, frames };
  };

  // Nothing kept: no drawn message.
  const emptyId = await b.open();
  const empty = await watchFrames(emptyId, true);
  assert.deepEqual(empty.frames, ['{"live":true}']);

  // Printed at 120 columns, resized to 70, printed again.
  const id = await b.open();
  const first = await joined(b, id);
  first.client.send(JSON.stringify({ cols: 120, rows: 30 }));
  await until(() => b.host.asked.some((m) => m.type === 'resize' && m.cols === 120 && m.rows === 30));
  b.host.say({ type: 'data', id, data: Buffer.from('wide ') });
  b.host.say({ type: 'data', id, data: Buffer.from('line\r\n') });
  await until(() => first.out() === 'wide line\r\n');
  first.client.send(JSON.stringify({ cols: 70, rows: 24 }));
  await until(() => b.host.asked.some((m) => m.type === 'resize' && m.cols === 70 && m.rows === 24));
  b.host.say({ type: 'data', id, data: Buffer.from('narrow line\r\n') });
  await until(() => first.out() === 'wide line\r\nnarrow line\r\n');
  first.client.close();
  await once(first.client, 'close');

  const viewer = await watchFrames(id, true);
  assert.deepEqual(viewer.frames, [
    '{"drawn":{"cols":120,"rows":30}}',
    'bin:wide line\r\n',
    '{"drawn":{"cols":70,"rows":24}}',
    'bin:narrow line\r\n',
    '{"drawn":null}',
    '{"live":true}',
  ]);
  b.host.say({ type: 'data', id, data: Buffer.from('after\r\n') });
  await until(() => viewer.frames.includes('bin:after\r\n'));
  assert.equal(viewer.frames.at(-1), 'bin:after\r\n');
  viewer.client.close();
  await once(viewer.client, 'close');

  // An older page that does not ask for drawn never receives drawn messages.
  const oldViewer = await watchFrames(id, false);
  assert.deepEqual(oldViewer.frames, ['bin:wide line\r\nnarrow line\r\nafter\r\n', '{"live":true}']);

  // Output kept by the terminal host has no size of its own and takes the terminal's current size.
  const hostId = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', cols: 96, rows: 28 })).body.id;
  b.host.say({ type: 'kept', id: hostId, data: Buffer.from('from host\r\n') });
  await new Promise((done) => setTimeout(done, 20));
  const hostViewer = await watchFrames(hostId, true);
  await until(() => hostViewer.frames.includes('{"drawn":null}'));
  assert.deepEqual(hostViewer.frames, [
    '{"live":true}',
    '{"drawn":{"cols":96,"rows":28}}',
    'bin:from host\r\n',
    '{"drawn":null}',
  ]);
});

test('F-174-T89: a terminal in a job folder starts with one line on the job, shown and never typed', async (t) => {
  let asks: string[] = [];
  let line: string | undefined | Error = 'Relay F-900-T02. The agent has finished.';
  const b = await base(t, {
    folders: () => ['home', 'relay/job-one'].map((id) => ({ id, label: id, path: tmpdir() })),
    hasProgram: () => true,
    about: async (folder) => {
      asks.push(folder);
      if (line instanceof Error) throw line;
      return line;
    },
  });
  const open = async (value: object) => (await b.call('POST', '/api/terminals', b.session, value)).body.id;
  const id = await open({ folder: 'relay/job-one' });
  b.host.say({ type: 'data', id, data: Buffer.from('% ') });
  const first = await joined(b, id);
  const shown = 'Relay F-900-T02. The agent has finished.\r\n% ';
  await until(() => first.out() === shown);
  first.client.send(Buffer.from('ls'));
  await until(() => first.out() === shown + 'ls');
  first.client.close();
  const again = await joined(b, id);
  await until(() => again.out() === shown + 'ls');
  assert.deepEqual(
    b.host.asked.filter((m) => m.type === 'input').map((m) => String(m.data)),
    ['ls'],
    'the shell gets only what the owner typed',
  );
  assert.deepEqual(asks, ['relay/job-one'], 'asked once, not at a reconnect');

  asks = [];
  await open({ folder: 'relay/job-one', agent: 'claude' });
  assert.deepEqual(asks, [], "an agent's own window has none");
  for (const none of [undefined, new Error('No answer.')]) {
    line = none;
    const plain = await open({ folder: 'home' });
    b.host.say({ type: 'data', id: plain, data: Buffer.from('% ') });
    const page = await joined(b, plain);
    await until(() => page.out() === '% ');
  }
});

test('a malformed frame closes the socket, not the terminal', async (t) => {
  const b = await base(t);
  const id = await b.open();
  for (const bad of ['nope', '{"cols":1,"rows":1}', '{"cols":80}', '{"cols":80,"rows":24,"run":"ls"}', '[]']) {
    const { client } = await joined(b, id);
    const closed = new Promise<number>((done) => client.once('close', done));
    client.send(bad);
    assert.equal(await closed, 1003, bad);
  }
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.terminals.length, 1);
});

test('no terminal opens without the guard of the protected folders, or without node-pty; the page hears why', async (t) => {
  for (const [options, off] of [
    [{ guard: undefined }, 'no-guard'],
    [{ installed: () => false }, 'no-package'],
  ] as const) {
    const b = await base(t, options);
    assert.equal((await b.call('GET', '/api/terminals', b.session)).body.off, off);
    assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 503);
    assert.equal(b.host.asked.length, 0);
    assert.equal(b.store.ledger.sorties(10).length, 0);
  }
  const b = await base(t);
  await b.open();
  const opened = b.host.asked[0]!;
  assert.ok(opened.type === 'open' && opened.command[0] === 'guard', 'the shell runs inside the guard');
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.off, null);
});

test('a guard that fails takes no place and writes no opening', async (t) => {
  let fails = true;
  const b = await base(t, {
    guard: (command) => {
      if (fails) throw new Error('No profile.');
      return command;
    },
  });
  for (let i = 0; i < MAX_TERMINALS; i++)
    assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 503);
  assert.equal(b.store.ledger.sorties(10).length, 0);
  fails = false;
  assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 201);
});

test('F-174-T74: at most 24 terminals, counted while they open too', async (t) => {
  const b = await base(t);
  const all = await Promise.all(
    Array.from({ length: MAX_TERMINALS + 3 }, () => b.call('POST', '/api/terminals', b.session, { folder: 'home' })),
  );
  assert.equal(MAX_TERMINALS, 24);
  assert.equal(all.filter((r) => r.status === 201).length, 24);
  assert.ok(MAX_WINDOWS >= 2 * MAX_TERMINALS, 'a layout keeps every terminal, and as many ended or other windows');
  // Two pages that reload at once each ask one ticket per terminal: the first must still be good.
  const ids = all.filter((r) => r.status === 201).map((r) => String(r.body.id));
  const tickets: string[] = [];
  for (const id of [...ids, ...ids])
    tickets.push(String((await b.call('POST', `/api/terminals/${id}/ticket`, b.session)).body.ticket));
  assert.ok(b.terminals.take(tickets[0]!), 'the first ticket was not pushed out');
  assert.equal(all.filter((r) => r.status === 409).length, 3);
  await b.call('DELETE', `/api/terminals/${all.find((r) => r.status === 201)!.body.id}`, b.session);
  assert.equal(
    (await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status,
    201,
    'a closed one frees its place',
  );
});

test('signing out ends the open sockets of that session', async (t) => {
  const b = await base(t);
  const { client } = await joined(b, await b.open());
  const closed = new Promise<number>((done) => client.once('close', done));
  assert.equal((await b.call('POST', '/api/session/revoke', TOKEN)).status, 200);
  client.send(Buffer.from('ls\r'));
  assert.equal(await closed, 4401);
  assert.ok(!b.host.asked.some((m) => m.type === 'input'), 'what was typed after it did not arrive');
});

test('the ledger holds the opening and the end, never what was typed or shown', async (t) => {
  const b = await base(t);
  const id = await b.open();
  const { client, out, text } = await joined(b, id);
  client.send(Buffer.from(SECRET));
  await until(() => out() === SECRET);
  b.host.say({ type: 'exit', id, code: 3 });
  await until(() => text.length > 1);
  assert.deepEqual(
    text.map((x) => JSON.parse(x) as unknown),
    [{ live: true }, { exit: 3 }],
    'the page may type once the last output was shown again',
  );
  const [sortie] = b.store.ledger.sorties(10) as { id: string; title: string; status: string }[];
  await until(() => b.store.ledger.events(sortie!.id).some((e) => e.kind === 'terminal.closed'));
  const events = b.store.ledger.events(sortie!.id);
  assert.equal(sortie!.status, 'done');
  assert.ok(events.some((e) => e.kind === 'approval.approve' && e.payload.source === 'owner-click'));
  assert.ok(
    events.some((e) => e.kind === 'grant.used'),
    'the executor used the grant',
  );
  const end = events.find((e) => e.kind === 'terminal.closed')!.payload as Record<string, unknown>;
  assert.equal(end.exitCode, 3);
  assert.equal(end.bytesIn, SECRET.length);
  assert.equal(end.bytesOut, SECRET.length);
  assert.equal(end.folder, b.home);
  assert.ok(end.started && end.ended);
  const dump = JSON.stringify(b.store.ledger.sorties(10)) + JSON.stringify(events);
  assert.ok(!dump.includes(SECRET));
  assert.equal(b.store.approvals(20).length, 0, 'no card waits for the owner');
});

test("the owner's rules may refuse a terminal, and nothing else may propose one", async (t) => {
  const b = await base(t);
  const sortieId = b.store.ledger.openSortie('misato', 'a terminal please', 'trusted');
  for (const tool of ['terminal.open', 'terminal.close', 'Terminal.Open '])
    await assert.rejects(
      async () => b.store.runAction(sortieId, { tool, args: { folder: b.home }, stage: 'production' }),
      /no tool by that name|only from/,
      tool,
    );
  const { policy } = b.store.ledger;
  const denied = new Store(
    ':memory:',
    { policy: { ...policy, deny: ['terminal.open'] }, source: 'test' },
    { home: b.home },
  );
  try {
    assert.throws(() => recordTerminalOpen(denied.ledger, { folder: b.home, label: 'Home', device: 'dashboard' }));
  } finally {
    denied.close();
  }
});

test('when the terminal host fails, the service goes on and the next terminal gets a new host', async (t) => {
  const b = await base(t);
  const id = await b.open();
  const { text } = await joined(b, id);
  b.host.say({ type: 'gone' });
  await until(() => text.length > 1);
  assert.deepEqual(JSON.parse(text[1]!), { exit: null });
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.terminals.length, 0);
  assert.ok(await b.open());
});

test('every terminal ends when NERV stops', async (t) => {
  const b = await base(t);
  await joined(b, await b.open());
  await b.terminals.stop();
  assert.ok(b.host.stopped);
  assert.equal((await b.call('POST', '/api/terminals', b.session, { folder: 'home' })).status, 503);
});

test("the shell's environment is an allowlist: none of NERV's own values", () => {
  const env = terminalEnv({
    PATH: '/usr/bin',
    HOME: '/home/x',
    LANG: 'it_IT.UTF-8',
    SHELL: '/bin/zsh',
    TERM: 'dumb',
    CODEX_HOME: '/home/x/.codex',
    CLAUDE_CONFIG_DIR: '/home/x/.claude',
    NERV_TOKEN: SECRET,
    NERV_HOME: SECRET,
    ANTHROPIC_API_KEY: SECRET,
    GITHUB_TOKEN: SECRET,
    NODE_OPTIONS: SECRET,
    NODE_CHANNEL_FD: '3',
  });
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/x',
    LANG: 'it_IT.UTF-8',
    SHELL: '/bin/zsh',
    TERM: 'xterm-256color',
    CODEX_HOME: '/home/x/.codex',
    CLAUDE_CONFIG_DIR: '/home/x/.claude',
    ...GUARDED_GIT,
    AGY_ENABLE_SHARED_SERVER: '0',
  });
});

test('the folders: home and the worktrees, then the protected ones marked read-only; never a link to one', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-folders-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'relay');
  const trees = join(root, 'relay.worktrees');
  const install = join(root, '.nerv-app');
  for (const d of [join(repo, '.git'), join(trees, 'fix-1'), join(trees, 'job-abc'), join(trees, 'plain'), install])
    mkdirSync(d, { recursive: true });
  for (const w of ['fix-1', 'job-abc'])
    writeFileSync(join(trees, w, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', w)}\n`);
  symlinkSync(repo, join(trees, 'to-primary'));
  symlinkSync(install, join(trees, 'to-install'));
  const read = (home: string, installs = [install]) =>
    terminalFolders({ home, repos: [{ id: 'relay', localPath: repo }], installs });
  assert.deepEqual(
    read(root).map((f) => f.id),
    ['home', 'relay/fix-1', 'relay/job-abc', 'install/.nerv-app', 'relay'],
  );
  assert.deepEqual(
    read(root)
      .filter((f) => f.readOnly)
      .map((f) => f.path),
    [install, repo],
    'the install folder and the primary checkout come last, marked read-only',
  );
  assert.equal(read(root)[1]!.path, join(trees, 'fix-1'));
  assert.deepEqual(
    read(root, [trees]).map((f) => f.id),
    ['home', `install/${basename(trees)}`, 'relay'],
    'a worktree inside a protected folder is not offered as one to write in',
  );
  assert.deepEqual(
    read(repo).map((f) => f.id),
    ['relay/fix-1', 'relay/job-abc', 'install/.nerv-app', 'relay'],
    'nor a home that is one',
  );
});

// F-174-T29
test('main moved while a terminal was open: the page and the ledger name the checkout', async (t) => {
  const asked: ReadonlyMap<string, string>[] = [];
  const mains = new Map([['/invented/relay', 'a'.repeat(40)]]);
  const b = await base(t, {
    mains: {
      mains: async () => mains,
      moved: async (before) => {
        asked.push(before);
        return ['relay'];
      },
    },
  });
  const opened = await b.call('POST', '/api/terminals', b.session, { folder: 'home' });
  assert.deepEqual((await b.call('GET', '/api/terminals', b.session)).body.mainMoved, []);
  await b.call('DELETE', `/api/terminals/${opened.body.id}`, b.session);
  await until(() => asked.length === 1);
  assert.equal(asked[0], mains, 'compared with where main was when it opened');
  assert.deepEqual((await b.call('GET', '/api/terminals', b.session)).body.mainMoved, ['relay']);
  const [sortie] = b.store.ledger.sorties(1) as { id: string }[];
  await until(() => JSON.stringify(b.store.ledger.events(sortie!.id)).includes('"mainMoved":["relay"]'));
});

test('the page may type at once in a new terminal, and after the kept output when it joins again', async (t) => {
  const b = await base(t);
  const id = await b.open();
  b.host.say({ type: 'data', id, data: Buffer.from('question') });
  const order = async () => {
    const heard: string[] = [];
    const client = new WebSocket(`ws://${b.at}/terminal?ticket=${await b.ticket(id)}`, {
      headers: { origin: `http://${b.at}` },
    });
    client.on('message', (d) => heard.push(String(d)));
    await until(() => heard.length === 2);
    client.terminate();
    return heard;
  };
  const live = '{"live":true}';
  assert.deepEqual(await order(), [live, 'question']);
  assert.deepEqual(await order(), ['question', live]);
});

/** What reached the shell since the terminal opened: typed text and sizes, in order. */
const reached = (host: FakeHost) =>
  host.asked.flatMap((m) =>
    m.type === 'input' ? [String(m.data)] : m.type === 'resize' ? [`${m.cols}x${m.rows}`] : [],
  );
const TAKE = '{"take":true}';

test('F-174-T44: one view types and sets the size, the others watch until one asks', async (t) => {
  const b = await base(t);
  const id = await b.open();
  const first = await joined(b, id);
  first.client.send('{"cols":100,"rows":30}');
  await until(() => reached(b.host).length === 1);
  const second = await joined(b, id);
  await until(() => second.text.includes('{"watch":{"cols":100,"rows":30}}'));

  // Refused, and the view stays: a key pressed while another view takes over is no mistake.
  second.client.send(Buffer.from('no'));
  second.client.send('{"cols":40,"rows":20}');
  second.client.send(TAKE);
  await until(() => second.text.includes('{"typing":true}'));
  assert.deepEqual(reached(b.host), ['100x30'], 'nothing of the watching view reached the shell');
  await until(() => first.text.includes('{"watch":{"cols":100,"rows":30}}'));

  first.client.send(Buffer.from('late'));
  first.client.send('{"cols":101,"rows":31}');
  second.client.send('{"cols":40,"rows":20}');
  await until(() => first.text.includes('{"watch":{"cols":40,"rows":20}}'));
  second.client.send(Buffer.from('yes'));
  await until(() => first.out() === 'yes' && second.out() === 'yes');
  assert.deepEqual(reached(b.host), ['100x30', '40x20', 'yes']);
  assert.equal(b.host.asked.filter((m) => m.type === 'open').length, 1, 'the program is never started again');
});

test('F-174-T44: when the typing view goes away, the next one that asks gets it', async (t) => {
  const b = await base(t);
  const id = await b.open();
  const typing = await joined(b, id);
  const watching = await joined(b, id);
  await until(() => watching.text.some((x) => x.includes('watch')));
  typing.client.close();
  await once(typing.client, 'close');
  const third = await joined(b, id);
  await until(() => third.text.some((x) => x.includes('watch')));
  watching.client.send(Buffer.from('no'));
  third.client.send(Buffer.from('no'));
  third.client.send(TAKE);
  await until(() => third.text.includes('{"typing":true}'));
  third.client.send(Buffer.from('yes'));
  await until(() => watching.out() === 'yes');
  assert.deepEqual(reached(b.host), ['yes']);

  for (const { client } of [watching, third]) {
    client.close();
    await once(client, 'close');
  }
  const alone = await joined(b, id);
  alone.client.send(Buffer.from('alone'));
  await until(() => alone.out().endsWith('alone'));
  assert.ok(!alone.text.some((x) => x.includes('watch')), 'the only view types without asking');
});

test("F-174-T44: a paired phone that looks does not type or change the Mac's size until it asks", async (t) => {
  const b = await base(t);
  const id = await b.open();
  const mac = await joined(b, id);
  mac.client.send('{"cols":120,"rows":40}');
  await until(() => reached(b.host).length === 1);
  const { code } = (await b.call('POST', '/api/device/codes', b.session)).body;
  const device = (await b.call('POST', '/api/device/pair', '', { code, name: 'Phone' })).body.token;
  const { ticket } = (await b.call('POST', `/api/terminals/${id}/ticket`, device)).body;
  const phone = await b.connect('?ticket=' + ticket);
  assert.ok('client' in phone);
  phone.client.send('{"cols":40,"rows":20}');
  phone.client.send(Buffer.from('no'));
  phone.client.send(TAKE);
  await until(() => phone.text.includes('{"typing":true}'));
  assert.deepEqual(reached(b.host), ['120x40']);
  phone.client.send(Buffer.from('ls'));
  await until(() => mac.out() === 'ls');
});

test('the RPC socket still refuses a browser, and /terminal is unknown without terminals', async (t) => {
  const store = new Store(':memory:');
  const server = makeServer(store, TOKEN, {});
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    store.close();
  });
  const port = (server.address() as AddressInfo).port;
  for (const path of ['/rpc', '/terminal?ticket=x']) {
    const status = await new Promise<number>((done, fail) => {
      const req = request({
        port,
        path,
        headers: {
          'connection': 'Upgrade',
          'upgrade': 'websocket',
          'origin': `http://127.0.0.1:${port}`,
          'sec-websocket-version': '13',
          'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==',
        },
      });
      req.on('response', (res) => {
        res.resume();
        done(res.statusCode!);
      });
      req.on('error', fail);
      req.end();
    });
    assert.equal(status, 401, path);
  }
});

const LEFT = { id: '00000000-0000-4000-8000-000000000001', folder: 'home', x: 0, y: 0, width: 0.5, height: 1 };
const RIGHT = { ...LEFT, id: '00000000-0000-4000-8000-000000000002', x: 0.5 };
const LAYOUT = '/api/terminals/layout';

test('F-174-T03: each device keeps its own window layout, until it is removed', async (t) => {
  const b = await base(t);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, []);
  assert.equal((await b.call('PUT', LAYOUT, b.session, { windows: [LEFT, RIGHT] })).status, 200);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [LEFT, RIGHT]);

  const { code } = (await b.call('POST', '/api/device/codes', b.session)).body;
  const phone = (await b.call('POST', '/api/device/pair', '', { code, name: 'Phone' })).body.token;
  assert.deepEqual((await b.call('GET', LAYOUT, phone)).body.windows, [], 'the phone does not get the desktop’s');
  assert.equal((await b.call('PUT', LAYOUT, phone, { windows: [RIGHT] })).status, 200);
  assert.deepEqual((await b.call('GET', LAYOUT, phone)).body.windows, [RIGHT]);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [LEFT, RIGHT], 'nor does it change it');

  const kept = () => b.store.db.prepare('SELECT device FROM terminal_layouts ORDER BY device').all();
  assert.equal(kept().length, 2);
  const { devices } = (await b.call('GET', '/api/devices', b.session)).body;
  assert.equal((await b.call('DELETE', `/api/devices/${devices[0]!.id}`, b.session)).status, 200);
  assert.deepEqual(
    kept().map((x) => x.device),
    ['dashboard'],
  );
  assert.equal((await b.call('PUT', LAYOUT, b.session, { windows: [] })).status, 200);
  assert.equal(kept().length, 0, 'an empty layout leaves nothing behind');
});

test('F-174-T46: the desk and the laptop alone each keep a layout on one device, until it is removed', async (t) => {
  const b = await base(t);
  const { code } = (await b.call('POST', '/api/device/codes', b.session)).body;
  const laptop = (await b.call('POST', '/api/device/pair', '', { code, name: 'Laptop' })).body.token;
  const of = async (query: string) => (await b.call('GET', LAYOUT + query, laptop)).body.windows;
  const save = async (input: object) => (await b.call('PUT', LAYOUT, laptop, input)).status;
  assert.equal(await save({ windows: [LEFT, RIGHT], screens: '1728x1117-extended' }), 200);
  assert.equal(await save({ windows: [RIGHT], screens: '1728x1117' }), 200);
  assert.deepEqual(await of('?screens=1728x1117-extended'), [RIGHT], 'the terminal closed on the laptop is gone');
  assert.equal(await save({ windows: [LEFT, RIGHT], screens: '1728x1117-extended' }), 200);
  assert.deepEqual(await of('?screens=1728x1117'), [RIGHT]);
  assert.deepEqual(await of('?screens=1920x1080'), [LEFT, RIGHT], 'the last one');
  assert.deepEqual(await of('?screens=1920x1080&exact=1'), []);
  assert.deepEqual(await of(''), [LEFT, RIGHT]);
  assert.deepEqual((await b.call('GET', `${LAYOUT}?screens=1728x1117`, b.session)).body.windows, []);
  assert.equal(await save({ windows: [LEFT], screens: 'x'.repeat(99) }), 400);
  assert.equal(await save({ window: LEFT.id, as: { ...LEFT, folder: 'documents' } }), 200);
  assert.deepEqual(await of(`?window=${LEFT.id}`), [{ ...LEFT, folder: 'documents' }, RIGHT]);

  const { devices } = (await b.call('GET', '/api/devices', b.session)).body;
  assert.equal((await b.call('DELETE', `/api/devices/${devices[0]!.id}`, b.session)).status, 200);
  assert.deepEqual(b.store.db.prepare('SELECT device FROM terminal_screen_layouts').all(), []);
});

test('F-174-T13: a layout that arrives while its device is removed is not kept', async (t) => {
  const b = await base(t);
  const { code } = (await b.call('POST', '/api/device/codes', b.session)).body;
  const phone = (await b.call('POST', '/api/device/pair', '', { code, name: 'Phone' })).body.token;
  const { devices } = (await b.call('GET', '/api/devices', b.session)).body;
  const text = JSON.stringify({ windows: [LEFT] });
  const arrived = once(b.server, 'request');
  const save = request(`http://${b.at}${LAYOUT}`, {
    method: 'PUT',
    headers: { 'authorization': `Bearer ${phone}`, 'content-type': 'application/json', 'content-length': text.length },
  });
  const status = new Promise((done, fail) => {
    save.once('response', (r) => done(r.resume().statusCode));
    save.once('error', fail);
  });
  save.write(text.slice(0, 5));
  await arrived;
  // One more answer, so the first request surely waits for the rest of its text.
  await b.call('GET', LAYOUT, b.session);
  assert.equal((await b.call('DELETE', `/api/devices/${devices[0]!.id}`, b.session)).status, 200);
  save.end(text.slice(5));
  assert.equal(await status, 403);
  assert.deepEqual(b.store.db.prepare('SELECT device FROM terminal_layouts').all(), []);
});

test('F-174-T68: at its start the base deletes the layouts of devices no longer paired', async (t) => {
  const { runtime, close } = await setup([], { triggers: [] });
  t.after(() => close());
  const folder = mkdtempSync(join(tmpdir(), 'nerv-devices-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const deviceFile = join(folder, 'devices.json');
  const now = Date.now();
  let clock = now - DEVICE_IDLE_MS;
  const book = new DeviceBook(() => TOKEN, deviceFile, { now: () => clock });
  const lapsed = book.pair('Old phone')!.id;
  // Not yet lapsed when the other pairs, so the file names both.
  clock = now - 1000;
  const paired = book.pair('Phone')!.id;
  for (const device of [lapsed, paired, 'dashboard']) await runtime.saveTerminalLayout(device, [LEFT]);
  const kept = async () => {
    const devices = [];
    for (const device of [lapsed, paired, 'dashboard'])
      if ((await runtime.terminalLayout(device)).length) devices.push(device);
    return devices;
  };

  // The phone apps' own listener knows no paired devices.
  makeServer(runtime, TOKEN, { tls: {} as never, native: {} as never });
  assert.deepEqual(await kept(), [lapsed, paired, 'dashboard']);
  makeServer(runtime, TOKEN, { deviceFile });
  assert.deepEqual(await kept(), [paired, 'dashboard']);
  // A new admin token ends every device.
  makeServer(runtime, 'n'.repeat(32), { deviceFile });
  assert.deepEqual(await kept(), ['dashboard']);
});

test('F-174-T65: a window that ends outside the area is refused, a rounding error is not', async (t) => {
  const b = await base(t);
  const outside = [
    { ...LEFT, x: 0.6 },
    { ...LEFT, y: 0.1 },
    { ...LEFT, x: 1, y: 1 },
    { ...LEFT, x: 0.502 },
  ];
  for (const window of outside)
    assert.equal(
      (await b.call('PUT', LAYOUT, b.session, { windows: [RIGHT, window] })).status,
      400,
      JSON.stringify(window),
    );
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [], 'nothing of them is kept');
  // Shares of the area as the page sends them: 0.7 + 0.1 + 0.2 and the like end a hair above 1.
  const hair = { ...LEFT, x: 0.7 + 0.1, width: 0.2 + Number.EPSILON };
  assert.ok(hair.x + hair.width > 1);
  assert.equal((await b.call('PUT', LAYOUT, b.session, { windows: [hair] })).status, 200);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [hair]);
});

test('F-174-T13: the Files window and a file keep their place too, and nothing else passes for one', async (t) => {
  const b = await base(t);
  const at = { x: 0, y: 0, width: 0.5, height: 1 };
  const files = { id: '00000000-0000-4000-8000-000000000001', folder: 'files', show: 'files', ...at };
  const file = { id: '00000000-0000-4000-8000-000000000002', folder: 'home', show: 'file', path: 'a/b.txt', ...at };
  const put = async (...windows: unknown[]) => (await b.call('PUT', LAYOUT, b.session, { windows })).status;
  assert.equal(await put(files, file), 200);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [files, file]);
  for (const odd of [
    { ...files, show: 'all' },
    { ...files, path: 'a' },
    { ...files, agent: 'claude' },
    { ...file, path: '' },
    { ...file, path: 7 },
    { ...file, path: 'x'.repeat(4097) },
    { ...file, show: undefined },
  ])
    assert.equal(await put(odd), 400, JSON.stringify(odd).slice(0, 200));
  const { path: _path, ...none } = file;
  assert.equal(await put(none), 400);
});

test('F-174-T18: the Database window keeps its place and the database that was open', async (t) => {
  const b = await base(t);
  const at = { x: 0, y: 0, width: 0.5, height: 1 };
  const none = { id: '00000000-0000-4000-8000-000000000003', folder: 'database', show: 'database', ...at };
  const open = { ...none, folder: 'project:relay', path: 'data/parts.db' };
  const put = async (window: unknown) => (await b.call('PUT', LAYOUT, b.session, { windows: [window] })).status;
  for (const window of [none, open]) {
    assert.equal(await put(window), 200);
    assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, [window]);
  }
  for (const odd of [
    { ...open, path: '' },
    { ...open, path: 7 },
    { ...open, agent: 'claude' },
    { ...open, sql: 'x' },
  ])
    assert.equal(await put(odd), 400, JSON.stringify(odd));
});

test('F-174-T31: minimized, maximized and the folder of a Files window come back with the layout', async (t) => {
  const b = await base(t);
  const at = { x: 0, y: 0, width: 0.5, height: 1 };
  const files = {
    id: '00000000-0000-4000-8000-000000000011',
    folder: 'project:relay',
    show: 'files',
    path: 'src',
    ...at,
  };
  const windows = [
    { ...files, state: 'minimized' },
    { ...LEFT, state: 'maximized' },
  ];
  const put = async (...sent: unknown[]) => (await b.call('PUT', LAYOUT, b.session, { windows: sent })).status;
  assert.equal(await put(...windows), 200);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, windows);
  assert.equal(await put({ ...LEFT, state: 'gone' }), 400);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, windows, 'a refused one changes nothing');
});

test('F-174-T03: a malformed layout is refused, and so is anyone but the signed-in owner', async (t) => {
  const b = await base(t);
  const bad: unknown[] = [
    undefined,
    'x',
    [null],
    [{ ...LEFT, id: 'one' }],
    [{ ...LEFT, folder: '' }],
    [{ ...LEFT, folder: 'x'.repeat(201) }],
    [{ ...LEFT, x: -0.1 }],
    [{ ...LEFT, width: 1.1 }],
    [{ ...LEFT, height: '1' }],
    [{ ...LEFT, y: null }],
    [{ ...LEFT, more: 1 }],
    [LEFT, LEFT],
    Array.from({ length: MAX_WINDOWS + 1 }, (_, i) => ({ ...LEFT, id: LEFT.id.slice(0, -2) + String(10 + i) })),
  ];
  for (const windows of bad)
    assert.equal((await b.call('PUT', LAYOUT, b.session, { windows })).status, 400, JSON.stringify(windows));
  assert.equal((await b.call('PUT', LAYOUT, b.session, { windows: [LEFT], more: 1 })).status, 400);
  assert.equal((await b.call('PUT', LAYOUT, TOKEN, { windows: [LEFT] })).status, 403);
  assert.equal((await b.call('GET', LAYOUT, 'x'.repeat(64))).status, 401);
  assert.deepEqual((await b.call('GET', LAYOUT, b.session)).body.windows, []);
});

const AGENT_LINES = {
  claude: `claude --settings '{"sandbox":{"enabled":false}}'`,
  codex: 'codex --no-daemon --sandbox danger-full-access',
  qwen: 'qwen',
  agy: 'agy --no-server',
  opencode: 'opencode --standalone',
};
/** A shell that reads a line asks for paste marks (mode 2004), as zsh, fish and bash from 5.1 do. */
const PROMPT = '\x1b[?2004hready> ';
const quiet = () => new Promise((done) => setTimeout(done, 400));
const typed = (host: FakeHost) =>
  host.asked.flatMap((m) => (m.type === 'input' ? [Buffer.from(m.data).toString()] : []));
const FOLDERS = [
  { id: 'home', label: '~', path: '/invented/home' },
  { id: 'relay/fix', label: 'relay · fix', path: '/invented/relay.worktrees/fix', repo: '/invented/relay' },
  { id: 'relay', label: 'relay', path: '/invented/relay', readOnly: true as const },
];
const launcher = (t: TestContext, options: Partial<ConstructorParameters<typeof Terminals>[0]> = {}) =>
  base(t, {
    folders: () => FOLDERS,
    codex: (tree, repo, command = []) => ['codex-guard', tree, repo, ...command],
    hasProgram: () => true,
    ...options,
  });

test('each agent has one fixed command, with no key and no saved setting', () => {
  assert.deepEqual(Object.fromEntries(TERMINAL_AGENTS.map((a) => [a.id, a.line])), AGENT_LINES);
});

test("an agent's command is typed in and waits for Enter; once run it starts by itself", async (t) => {
  const b = await launcher(t);
  const start = async () =>
    (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body.id;
  const first = await start();
  b.host.say({ type: 'data', id: first, data: Buffer.from(PROMPT) });
  await until(() => typed(b.host).length === 1);
  assert.deepEqual(typed(b.host), ['agy --no-server'], 'typed, not run');
  const { client } = await joined(b, first);
  // What the page's emulator answers by itself is not the owner's Enter.
  client.send(Buffer.from('\x1b[I'));
  client.send(Buffer.from('\r'));
  await until(() => typed(b.host).length === 3);
  await until(() => usedCommands(b.store.db).length === 1);
  const second = await start();
  b.host.say({ type: 'data', id: second, data: Buffer.from(PROMPT) });
  await until(() => typed(b.host).length === 4);
  assert.equal(typed(b.host)[3], 'agy --no-server\r');
  const other = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'qwen' })).body.id;
  b.host.say({ type: 'data', id: other, data: Buffer.from(PROMPT) });
  await until(() => typed(b.host).length === 5);
  assert.match(typed(b.host)[4]!, /^qwen --session-id [a-f0-9-]{36}$/, 'another command waits again');
});

test('a command changed before Enter, by the arrow for the last one say, does not count as run', async (t) => {
  const b = await launcher(t);
  const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
  b.host.say({ type: 'data', id, data: Buffer.from(PROMPT) });
  await until(() => typed(b.host).length === 1);
  const { client } = await joined(b, id);
  client.send(Buffer.from('\x1b[A'));
  client.send(Buffer.from('\r'));
  await until(() => typed(b.host).length === 3);
  assert.deepEqual(usedCommands(b.store.db), []);
});

test('what the owner types before the command stops it: nothing joins, runs by itself or counts as run', async (t) => {
  for (const before of [false, true]) {
    const b = await launcher(t);
    if (before) useCommand(b.store.db, 'agy --no-server');
    const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
    const { client, text } = await joined(b, id);
    client.send(Buffer.from('rm -r '));
    b.host.say({ type: 'data', id, data: Buffer.from(PROMPT) });
    await until(() => text.some((x) => x.includes('typed')));
    await quiet();
    assert.deepEqual(typed(b.host), ['rm -r '], before ? 'a command used before' : 'the first time');
    assert.deepEqual(JSON.parse(text.at(-1)!), { typed: false }, 'the page hears that no command comes');
    client.send(Buffer.from('\r'));
    await until(() => typed(b.host).length === 2);
    await quiet();
    assert.deepEqual(usedCommands(b.store.db), before ? ['agy --no-server'] : []);
  }
});

/** All that @xterm/xterm 6.0.0 answers by itself with NERV's settings, each in a frame of its own. */
const ANSWERS = [
  '\x1b[I',
  '\x1b[O',
  '\x1b[?1;2c',
  '\x1b[>0;276;0c',
  '\x1b[0n',
  '\x1b[3;17R',
  '\x1b[?3;17R',
  '\x1b[?2004;1$y',
  '\x1b[4;2$y',
  '\x1b]4;12;rgb:0000/ffff/0a0b\x1b\\',
  '\x1b]11;rgb:0000/0000/0000\x1b\\',
  '\x1bP1$r0"q\x1b\\',
  '\x1bP1$r61;1"p\x1b\\',
  '\x1bP1$r1;24r\x1b\\',
  '\x1bP1$r0m\x1b\\',
  '\x1bP1$r2 q\x1b\\',
  '\x1bP0$r\x1b\\',
];
/** What a paste without marks can hold: the shape of an answer around, before or after a text. */
const NO_ANSWERS = [
  '\x1bP x; rm -r \x1b\\',
  '\x1bP1$r; rm -r \x1b\\',
  '\x1b]11;rm -r \x07',
  '\x1b]11;rgb:; rm -r \x1b\\',
  '\x1b[Irm -r ',
  'rm -r \x1b[I',
  '\x1b[I\x1b[O',
  '\x1b[5n',
  '\x1b]',
];

test("only an exact answer of the page's emulator leaves the command to come", async (t) => {
  const b = await launcher(t);
  useCommand(b.store.db, 'agy --no-server');
  const early = async (sent: string) => {
    const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
    const { client } = await joined(b, id);
    const before = typed(b.host).length;
    client.send(Buffer.from(sent));
    await until(() => typed(b.host).length > before);
    b.host.say({ type: 'data', id, data: Buffer.from(PROMPT) });
    await quiet();
    const got = typed(b.host).slice(before);
    b.terminals.close(id);
    client.terminate();
    return got;
  };
  for (const answer of ANSWERS)
    assert.deepEqual(await early(answer), [answer, 'agy --no-server\r'], JSON.stringify(answer));
  for (const text of NO_ANSWERS) assert.deepEqual(await early(text), [text], JSON.stringify(text));
});

test('a text in the shape of an answer, pasted after the command, does not count as an unchanged run', async (t) => {
  for (const text of NO_ANSWERS) {
    const b = await launcher(t);
    const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
    b.host.say({ type: 'data', id, data: Buffer.from(PROMPT) });
    await until(() => typed(b.host).length === 1);
    const { client } = await joined(b, id);
    client.send(Buffer.from(text));
    client.send(Buffer.from('\r'));
    await until(() => typed(b.host).length === 3);
    assert.deepEqual(usedCommands(b.store.db), [], JSON.stringify(text));
  }
});

test('a question of a start-up file does not get the command, however long it stands', async (t) => {
  for (const before of [false, true]) {
    const b = await launcher(t);
    if (before) useCommand(b.store.db, 'agy --no-server');
    const start = async () => {
      const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
      return { id, ...(await joined(b, id)) };
    };
    // Enter alone answers the question: no command comes, and none counts as run.
    const one = await start();
    b.host.say({ type: 'data', id: one.id, data: Buffer.from('Update now? [y/N] ') });
    await quiet();
    assert.deepEqual(typed(b.host), []);
    one.client.send(Buffer.from('\r'));
    await until(() => one.text.some((x) => x.includes('typed')));
    b.host.say({ type: 'data', id: one.id, data: Buffer.from(PROMPT) });
    await quiet();
    assert.deepEqual(typed(b.host), ['\r']);
    assert.deepEqual(usedCommands(b.store.db), before ? ['agy --no-server'] : []);
    // A question that ends by itself: the command comes at the prompt after it.
    const two = await start();
    b.host.say({ type: 'data', id: two.id, data: Buffer.from('\x1b[?2004h\x1b[?2004lUpdate now? [y/N] ') });
    await quiet();
    assert.equal(typed(b.host).length, 1, 'paste marks switched off again are no prompt');
    b.host.say({ type: 'data', id: two.id, data: Buffer.from(PROMPT) });
    await until(() => typed(b.host).length === 2);
    assert.equal(typed(b.host)[1], before ? 'agy --no-server\r' : 'agy --no-server');
  }
});

test('a shell that never asks for paste marks gets no command, and the page hears which one', async (t) => {
  const b = await launcher(t, { typeByMs: 300 });
  for (const said of ['', 'bash-3.2$ ']) {
    const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'agy' })).body;
    const { text } = await joined(b, id);
    if (said) b.host.say({ type: 'data', id, data: Buffer.from(said) });
    await until(() => text.some((x) => x.includes('typed')));
    assert.deepEqual(JSON.parse(text.at(-1)!), { typed: false, line: 'agy --no-server' });
    b.host.say({ type: 'data', id, data: Buffer.from(PROMPT) });
    await quiet();
    assert.deepEqual(typed(b.host), [], 'nor later, when the owner may be typing it');
  }
});

test('Codex opens only in a worktree, inside its own guard; without that guard never', async (t) => {
  const b = await launcher(t);
  const ask = (folder: string) => b.call('POST', '/api/terminals', b.session, { folder, agent: 'codex' });
  for (const folder of ['home', 'relay']) assert.equal((await ask(folder)).status, 400, folder);
  assert.equal((await ask('relay/fix')).status, 201);
  const opened = b.host.asked.find((m) => m.type === 'open');
  assert.ok(opened?.type === 'open');
  assert.deepEqual(opened.command.slice(0, 3), ['codex-guard', '/invented/relay.worktrees/fix', '/invented/relay']);
  assert.ok(!opened.command.includes('guard'));
  const none = await launcher(t, { codex: undefined });
  assert.equal(
    (await none.call('POST', '/api/terminals', none.session, { folder: 'relay/fix', agent: 'codex' })).status,
    503,
  );
  assert.equal(none.host.asked.length, 0);
});

test('a missing agent is listed with how to install it and does not open; an unknown one is refused', async (t) => {
  const b = await launcher(t, { hasProgram: (name) => name !== 'opencode' });
  const { agents } = (await b.call('GET', '/api/terminals', b.session)).body;
  assert.deepEqual(
    agents.map((a) => [a.id, a.name, a.install]),
    [
      ['claude', 'Claude Code', null],
      ['codex', 'Codex', null],
      ['qwen', 'Qwen Code', null],
      ['agy', 'agy', null],
      ['opencode', 'OpenCode', 'brew install opencode'],
    ],
  );
  const ask = (agent: unknown) => b.call('POST', '/api/terminals', b.session, { folder: 'home', agent });
  assert.equal((await ask('opencode')).status, 409);
  for (const agent of ['sh -c x', '', 1, null]) assert.equal((await ask(agent)).status, 400, String(agent));
  assert.equal(b.host.asked.length, 0);
});

test("an agent's terminal names it, in the list and in the kept windows, and gets no key of NERV's", async (t) => {
  const b = await launcher(t, {
    env: {
      PATH: '/usr/bin',
      HOME: '/invented',
      ANTHROPIC_API_KEY: SECRET,
      OPENAI_API_KEY: SECRET,
      GEMINI_API_KEY: SECRET,
    },
  });
  const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'claude' })).body;
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.terminals.length, 1);
  assert.equal(
    b.host.asked.some((m) => JSON.stringify(m).includes(SECRET)),
    false,
  );
  const window = { id, folder: 'home', agent: 'claude', x: 0, y: 0, width: 1, height: 1 };
  assert.equal((await b.call('PUT', '/api/terminals/layout', b.session, { windows: [window] })).status, 200);
  assert.deepEqual((await b.call('GET', '/api/terminals/layout', b.session)).body.windows, [window]);
  const odd = { ...window, agent: 'rm -rf' };
  assert.equal((await b.call('PUT', '/api/terminals/layout', b.session, { windows: [odd] })).status, 400);
});

const noTerminal = {
  skip: process.platform === 'win32' && 'NERV opens no terminal on Windows (F-174-T29: no guard there)',
};
test(
  'F-174-T04: a dropped file answers its quoted path; nothing is typed, kept or written down',
  noTerminal,
  async (t) => {
    const b = await base(t, { env: { PATH: '/usr/bin:/bin', SHELL: '/bin/sh' } });
    const id = await b.open();
    const at = join(b.home, "it's a plan.txt");
    writeFileSync(at, 'invented');
    const { size, mtimeMs } = statSync(at);
    const file = { name: "it's a plan.txt", size, modified: Math.floor(mtimeMs) };
    const drop = (value: unknown, bearer = b.session, to = id) =>
      b.call('POST', `/api/terminals/${to}/drop`, bearer, value);
    const r = await drop(file);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      found: [{ label: "~/it's a plan.txt", text: `'${b.home}/it'\\''s a plan.txt' ` }],
      partial: false,
      unread: [],
      silent: [],
      unsafe: false,
    });
    assert.equal(
      b.host.asked.filter((m) => m.type === 'input').length,
      0,
      'the page pastes it, the base types nothing',
    );

    const bad = 'x\x1b[201~\rtouch ran';
    writeFileSync(join(b.home, bad), 'invented');
    const made = statSync(join(b.home, bad));
    assert.deepEqual((await drop({ name: bad, size: made.size, modified: Math.floor(made.mtimeMs) })).body, {
      found: [],
      partial: false,
      unread: [],
      silent: [],
      unsafe: true,
    });
    for (const wrong of [
      {},
      { ...file, name: '' },
      { ...file, name: '../x' },
      { ...file, name: 'a/b' },
      { ...file, name: '..' },
      { ...file, size: -1 },
      { ...file, size: '1' },
      { ...file, modified: null },
      { ...file, more: 1 },
    ])
      assert.equal((await drop(wrong)).status, 400, JSON.stringify(wrong));
    assert.equal((await drop(file, TOKEN)).status, 403, 'the admin token');
    assert.equal((await drop(file, b.session, '0'.repeat(36))).status, 404);
    const [sortie] = b.store.ledger.sorties(1) as { id: string }[];
    assert.equal(
      JSON.stringify(b.store.ledger.events(sortie!.id)).includes('a plan'),
      false,
      'no file name in the ledger',
    );
  },
);

test('F-174-T05: a title that changes all the time reaches the page a few times a second, the last one always', async (t) => {
  const b = await base(t, { hasProgram: () => true });
  const id = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'claude' })).body.id;
  const { text } = await joined(b, id);
  const lines = () => text.flatMap((x) => (JSON.parse(x) as { says?: { line?: string } }).says?.line ?? []);
  const started = Date.now();
  for (let i = 1; i <= 100; i++) {
    b.host.say({ type: 'data', id, data: Buffer.from(`\x1b]2;Step ${i}\x07`) });
    await new Promise((done) => setTimeout(done, 10));
  }
  await until(() => lines().at(-1) === 'Step 100');
  const most = Math.ceil((Date.now() - started) / 250) + 1;
  assert.ok(lines().length > 1 && lines().length <= most, `${lines().length} of at most ${most}`);
});

test('F-174-T05: the window hears that its agent has ended when the shell is in front again', async (t) => {
  const b = await base(t, { hasProgram: () => true, env: { SHELL: '/bin/sh', HOME: '/tmp', PATH: '/usr/bin' } });
  const id = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'claude' })).body.id;
  const { text } = await joined(b, id);
  const last = () =>
    text.flatMap((x) => (JSON.parse(x) as { says?: { state: string; line?: string } }).says ?? []).at(-1);
  b.host.say({ type: 'front', id, name: 'claude' });
  b.host.say({ type: 'data', id, data: Buffer.from('\x1b]2;Sort the list\x07') });
  await until(() => last()?.line === 'Sort the list');
  b.host.say({ type: 'front', id, name: 'sh' });
  await until(() => last()?.state === 'ended');
  assert.deepEqual(last(), { state: 'ended' });
});

test("F-174-T05: an agent's window hears its state and line when they change; a plain shell says none", async (t) => {
  let now = Date.parse('2026-12-24T10:00:00Z');
  const b = await base(t, { hasProgram: () => true, clock: () => now });
  const shell = await b.open();
  const id = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', agent: 'claude' })).body.id;
  const { text, out, client } = await joined(b, id);
  const says = () => text.filter((x) => x.includes('says')).map((x) => (JSON.parse(x) as { says: unknown }).says);
  await until(() => says().length === 1);
  const opened = now;
  assert.deepEqual(says(), [{ state: 'quiet', since: opened }]);
  b.host.say({ type: 'data', id, data: Buffer.from('\x1b]2;Sort the list\x07...') });
  await until(() => says().length === 2);
  assert.deepEqual(says()[1], { state: 'working', line: 'Sort the list' });
  for (let i = 0; i < 5; i++) b.host.say({ type: 'data', id, data: Buffer.from('.') });
  await until(() => out().endsWith('........'));
  now += 4000;
  const quiet = { state: 'quiet', since: opened, line: 'Sort the list' };
  await until(() => says().length === 3);
  assert.deepEqual(says()[2], quiet, 'told once it is quiet, and only the change');
  const list = (await b.call('GET', '/api/terminals', b.session)).body.terminals;
  assert.deepEqual(list.find((x) => x.id === id)?.says, quiet);
  assert.equal(list.find((x) => x.id === shell)?.says, undefined);
  b.host.say({ type: 'data', id, data: Buffer.from('Go on?\x07') });
  await until(() => says().length === 4);
  assert.deepEqual(says()[3], { state: 'waiting', line: 'Sort the list' });
  now += 1000;
  client.send(Buffer.from('y'));
  await until(() => says().length === 5);
  assert.equal((says()[4] as { state: string }).state, 'working', 'answered: it no longer waits');
  const plain = await joined(b, shell);
  b.host.say({ type: 'data', id: shell, data: Buffer.from('\x1b]2;secret title\x07') });
  await until(() => plain.out().includes('secret'));
  assert.ok(!plain.text.some((x) => x.includes('says')));
});

test('B-618: inputLost reaches only connected pages of affected terminals, with no queue', async (t) => {
  const b = await base(t);
  const first = await b.open();
  const second = await b.open();
  const absent = await b.open();
  const one = await joined(b, first);
  const two = await joined(b, second);
  await until(() => one.text.includes('{"live":true}') && two.text.includes('{"live":true}'));
  b.host.say({ type: 'inputLost', ids: [first, absent] });
  await until(() => one.text.includes('{"inputLost":true}'));
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(
    one.text.filter((x) => x.includes('inputLost')),
    ['{"inputLost":true}'],
  );
  assert.deepEqual(
    two.text.filter((x) => x.includes('inputLost')),
    [],
    'a terminal whose input was not dropped hears nothing',
  );
  const late = await joined(b, absent);
  await until(() => late.text.includes('{"live":true}'));
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(late.text, ['{"live":true}']);
});

// F-174-T25 (docs/decisions/coding-remote-hosts.md, section 3): a terminal over SSH to a saved host.
const SAVED = [{ label: 'NERV-02', alias: 'nerv-02' }];

test('F-174-T25: a saved host opens `ssh -tt` with the alias, never trusting a new key or forwarding the agent', async (t) => {
  const b = await base(t, {
    sshHosts: () => SAVED,
    env: { PATH: '/usr/bin', SSH_AUTH_SOCK: '/tmp/agent.sock', NERV_TOKEN: SECRET },
  });
  const r = await b.call('POST', '/api/terminals', b.session, { host: 'NERV-02' });
  assert.equal(r.status, 201);
  const open = b.host.asked.find((m) => m.type === 'open') as Extract<HostRequest, { type: 'open' }>;
  const line = open.command.join(' ');
  assert.equal(open.command.at(-1), 'nerv-02', 'the alias comes last, as one word');
  for (const part of ['ssh', '-tt', 'BatchMode=yes', 'ConnectTimeout=10', 'ServerAliveInterval=30', 'ForwardAgent=no'])
    assert.ok(line.includes(part), part);
  assert.ok(!/StrictHostKeyChecking/i.test(line), 'the owner config decides about host keys');
  assert.equal(open.env.SSH_AUTH_SOCK, '/tmp/agent.sock', 'the agent socket reaches this process only');
  assert.ok(!JSON.stringify(open.env).includes(SECRET), 'NERV secrets are never passed');
  const list = (await b.call('GET', '/api/terminals', b.session)).body.terminals as { label: string; host?: string }[];
  assert.equal(list[0]!.label, 'NERV-02');
  assert.equal(list[0]!.host, 'NERV-02', 'the window header says which computer it runs on');
  const [sortie] = b.store.ledger.sorties(1) as { id: string }[];
  assert.ok(JSON.stringify(b.store.ledger.events(sortie!.id)).includes('NERV-02'), 'the ledger keeps the label');
});

test('F-174-T25: only a saved host opens, and a host is not a folder or an agent', async (t) => {
  const b = await base(t, { sshHosts: () => SAVED });
  for (const value of [{ host: 'other' }, { host: 'nerv-02' }, { host: 'NERV-02', agent: 'claude' }, { host: 7 }])
    assert.equal((await b.call('POST', '/api/terminals', b.session, value)).status, 400, JSON.stringify(value));
  assert.equal(b.host.asked.filter((m) => m.type === 'open').length, 0);
});

test('F-174-T25: a remote terminal counts in the same limit as a local one', async (t) => {
  const b = await base(t, { sshHosts: () => SAVED });
  for (let i = 0; i < MAX_TERMINALS; i++)
    assert.equal((await b.call('POST', '/api/terminals', b.session, { host: 'NERV-02' })).status, 201);
  assert.equal((await b.call('POST', '/api/terminals', b.session, { host: 'NERV-02' })).status, 409);
});

test('F-174-T25: a dropped link ends the window and nothing reconnects by itself', async (t) => {
  const b = await base(t, { sshHosts: () => SAVED });
  const id = (await b.call('POST', '/api/terminals', b.session, { host: 'NERV-02' })).body.id;
  b.host.say({ type: 'exit', id, code: 255 });
  await new Promise((done) => setTimeout(done, 50));
  assert.equal((await b.call('GET', '/api/terminals', b.session)).body.terminals.length, 0, 'the window ended');
  assert.equal(b.host.asked.filter((m) => m.type === 'open').length, 1, 'no second open came by itself');
});

/** A base with a repository "relay" (guarded) under home, whose Files window and terminals know the same folders. */
async function withFiles(t: TestContext) {
  let home = '';
  const folders = () => [
    { id: 'home', label: '~', path: home },
    { id: 'relay', label: 'relay', path: join(home, 'code/relay'), readOnly: true as const },
  ];
  const b = await base(t, {
    env: { PATH: '/usr/bin:/bin', SHELL: '/bin/sh' },
    folders,
    find: (asked, what) =>
      filesApart(
        what,
        { home, projects: folders().slice(1), denied: [join(home, 'nerv-app')] },
        asked,
      ) as Promise<string>,
  });
  home = b.home;
  for (const at of ['code/relay/src', 'Desktop/parts', '.ssh', 'nerv-app/x', 'Library/x'])
    mkdirSync(join(home, at), { recursive: true });
  return b;
}

test(
  'F-174-T66: a deep folder is recorded, a path over the limit is refused in true words, capitals do not matter',
  noTerminal,
  async (t) => {
    let found = '';
    const saved: string[] = [];
    const b = await base(t, {
      folders: () => [
        { id: 'home', label: '~', path: '/h' },
        { id: 'relay', label: 'relay', path: '/h/Code/Relay', readOnly: true },
      ],
      find: async () => found,
      // What each record passes on its way to the process that keeps it.
      record: {
        open: async (x) => {
          validateParams('terminal.opened', { ...x });
          return 'sortie';
        },
        close: async () => {},
      },
      open: {
        list: async () => [],
        save: async (x) => {
          validateParams('terminal.openSave', { ...x });
          saved.push(x.label);
        },
        forget: async () => {},
      },
    });
    const open = async (path: string) => {
      found = path;
      return b.call('POST', '/api/terminals', b.session, { folder: 'home', within: 'x' });
    };
    const deep = '/h' + '/a folder with an ordinary long name'.repeat(8);
    assert.equal((await open(deep)).status, 201);
    assert.equal(saved[0]!.length, 200);
    assert.match(saved[0]!, /^~\/a folder with .+….+ long name$/);
    assert.equal((await open('/h/' + 'a'.repeat(997))).status, 201, 'the longest path');
    const before = b.host.asked.length;
    const long = await open('/h/' + 'a'.repeat(998));
    assert.deepEqual(
      [long.status, long.body.error],
      [400, "This folder's path is longer than 1000 characters: no terminal opens there."],
    );
    assert.equal(b.host.asked.length, before);
    assert.equal((await open('/h/code/relay/Src')).status, 201);
    const last = (await b.call('GET', '/api/terminals', b.session)).body.terminals.at(-1)!;
    assert.deepEqual([last.folder, last.within, last.label], ['relay', 'Src', 'relay/Src']);
  },
);

test('F-174-T66: a terminal opens in any folder the tree may show, inside the guard', noTerminal, async (t) => {
  const b = await withFiles(t);
  const open = (value: object, bearer = b.session) => b.call('POST', '/api/terminals', bearer, value);
  const last = async () => (await b.call('GET', '/api/terminals', b.session)).body.terminals.at(-1)!;
  const asked = () => b.host.asked.flatMap((m) => (m.type === 'open' ? [m] : [])).at(-1)!;

  const { id } = (await open({ folder: 'home', within: 'Desktop/parts' })).body;
  assert.equal(asked().cwd, join(b.home, 'Desktop/parts'));
  assert.equal(asked().command[0], 'guard');
  const { folder, within, label } = await last();
  assert.deepEqual({ folder, within, label }, { folder: 'home', within: 'Desktop/parts', label: '~/Desktop/parts' });

  assert.equal((await open({ folder: 'home', within: 'code/relay/src' })).status, 201);
  assert.deepEqual([(await last()).folder, (await last()).within], ['relay', 'src'], 'the guarded folder it is in');
  assert.equal((await open({ folder: 'home', within: 'code/relay' })).status, 201);
  assert.deepEqual([(await last()).folder, (await last()).within], ['relay', undefined]);

  symlinkSync(join(b.home, '.ssh'), join(b.home, 'Desktop/keys'));
  writeFileSync(join(b.home, 'Desktop/a.txt'), 'invented');
  const before = b.host.asked.length;
  for (const [wrong, status] of [
    ['.ssh', 400],
    ['Desktop/keys', 400],
    ['nerv-app/x', 400],
    ['Library/x', 400],
    ['..', 400],
    ['/', 400],
    [7, 400],
    ['Desktop/a.txt', 404],
    ['none', 404],
  ] as const)
    assert.equal((await open({ folder: 'home', within: wrong })).status, status, String(wrong));
  assert.equal((await open({ folder: 'none', within: 'src' })).status, 404);
  assert.equal((await open({ folder: 'home', within: 'Desktop', agent: 'claude' })).status, 400, 'no agent there');
  assert.equal((await open({ folder: 'home', within: 'Desktop' }, TOKEN)).status, 403, 'the admin token');
  assert.equal(b.host.asked.length, before, 'nothing refused reached the host');

  const window = { id, folder: 'home', within: 'Desktop/parts', x: 0, y: 0, width: 1, height: 1 };
  const save = (w: object) => b.call('PUT', '/api/terminals/layout', b.session, { windows: [w] });
  assert.equal((await save(window)).status, 200);
  assert.deepEqual((await b.call('GET', '/api/terminals/layout', b.session)).body.windows, [window]);
  for (const odd of [{ within: '' }, { within: 1 }, { host: 'NERV-02' }, { show: 'files' }])
    assert.equal((await save({ ...window, ...odd })).status, 400, JSON.stringify(odd));
});

test('F-174-T85: a file of the tree answers its quoted path, when the tree may show it', noTerminal, async (t) => {
  const b = await withFiles(t);
  const { id } = (await b.call('POST', '/api/terminals', b.session, { folder: 'home', within: 'Desktop/parts' })).body;
  const drop = (value: object) => b.call('POST', `/api/terminals/${id}/drop`, b.session, value);
  writeFileSync(join(b.home, "Desktop/it's.stl"), 'invented');
  writeFileSync(join(b.home, 'code/relay/.env'), 'KEY=invented');
  writeFileSync(join(b.home, 'Desktop/x\x1b[201~y'), 'invented');
  const there = `${b.home}/Desktop/it's.stl`;
  assert.deepEqual((await drop({ place: 'desktop', path: "it's.stl" })).body.found, [
    { label: there, text: `'${b.home}/Desktop/it'\\''s.stl' ` },
  ]);
  const unsafe = (await drop({ place: 'desktop', path: 'x\x1b[201~y' })).body;
  assert.deepEqual([unsafe.found, unsafe.unsafe], [[], true]);
  for (const [place, path, status] of [
    ['project:relay', '.env', 400],
    ['home', '.ssh/key', 400],
    ['home', '../x', 400],
    ['none', 'x', 404],
    ['desktop', 'parts', 404],
    ['desktop', 7, 400],
  ] as const)
    assert.equal((await drop({ place, path })).status, status, `${place} ${path}`);
});
