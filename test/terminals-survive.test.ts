import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { endsOf, fakeNodePty, makeEnv, makePage, TOKEN, until } from './fixtures/terminal-host.ts';
import { DeviceBook } from '../src/device-book.ts';
import { Store } from '../src/store.ts';
import { createSocketHostLink } from '../src/terminal-host-link.ts';
import { startHostServer } from '../src/terminal-host-server.ts';
import { forgetOpenTerminal, listOpenTerminals, saveOpenTerminal } from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen } from '../src/terminal-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { openStore } from './fixtures/open-terminals.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };

test('terminal_open saves, lists and forgets open terminal ids and rejects invalid ids', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const id = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(listOpenTerminals(store.db), []);
  saveOpenTerminal(store.db, {
    id,
    sortieId: 's-1',
    folder: '/invented/home',
    device: 'dashboard',
    started: '2026-12-25T10:00:00.000Z',
    mains: { '/invented/repo': 'a'.repeat(40) },
    label: 'Home',
  });
  assert.equal(listOpenTerminals(store.db).length, 1);
  assert.equal(listOpenTerminals(store.db)[0]!.id, id);
  forgetOpenTerminal(store.db, id);
  assert.deepEqual(listOpenTerminals(store.db), []);
  assert.throws(() =>
    saveOpenTerminal(store.db, {
      id: 'not-a-uuid',
      sortieId: 's-1',
      folder: '/invented',
      device: 'dashboard',
      started: '2026-12-25T10:00:00.000Z',
      mains: {},
      label: 'Home',
    }),
  );
});

test('id is saved before open is sent, and a lost host reconciles with null exit and unknown byte counts', async (t) => {
  const { home, store } = makeEnv(t);
  let savedWhenSent = false;
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: 'Home', path: home }],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    lasting: true,
    open: openStore(store.db),
    guard: (cmd) => cmd,
    startHost: (hear) => ({
      send: (m) => {
        if (m.type === 'open') {
          savedWhenSent = listOpenTerminals(store.db).some((r) => r.id === m.id);
          assert.ok(m.note, 'note is given at the opening');
          queueMicrotask(() => hear({ type: 'opened', id: m.id }));
        }
      },
      stop: async () => {},
      leave: async () => {},
    }),
  });
  await terminals.open({ folder: 'home' }, 'dashboard');
  assert.equal(savedWhenSent, true, 'id saved in SQLite before open reached the host');
  await terminals.leave();
  assert.equal(listOpenTerminals(store.db).length, 1, 'leave keeps open terminal ids in SQLite');

  const next = new Terminals({
    folders: () => [{ id: 'home', label: 'Home', path: home }],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    lasting: true,
    open: openStore(store.db),
    guard: (cmd) => cmd,
    startHost: () => ({
      send: () => {},
      stop: async () => {},
      leave: async () => {},
      joinExisting: async () => false,
    }),
  });
  await next.join();
  assert.deepEqual(listOpenTerminals(store.db), []);
  const [sortie] = store.ledger.sorties(5) as { id: string }[];
  const closed = store.ledger.events(sortie!.id).find((e) => e.kind === 'terminal.closed')!.payload as Record<
    string,
    unknown
  >;
  assert.equal(closed.exitCode, null);
  assert.equal(closed.bytesIn, null);
  assert.equal(closed.bytesOut, null);
});

test('cursor question in kept output gets no answer after join, and notes rebuild the entry', posix, async (t) => {
  const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 50 });
  t.after(() => host.close());
  const opts = { ensureRunning: async () => {}, isAlive: async () => true };

  const first = makeTerminals(opts);
  const { id } = await first.open({ folder: 'home', agent: 'claude' }, 'Phone');
  spawned[0]!.pty.emit('before \x1b[6n prompt');
  await new Promise((done) => setTimeout(done, 30));
  await first.leave();

  const second = makeTerminals(opts);
  t.after(() => second.leave());
  await second.join();
  const listed = await second.list();
  assert.equal(listed.terminals.length, 1);
  assert.equal(listed.terminals[0]!.id, id);
  assert.equal(listed.terminals[0]!.agent, 'claude');

  const heard = await (await makePage(t, store, second)).show(id);
  assert.deepEqual(heard.slice(0, 2), ['before \x1b[6n prompt', '{"live":true}'], 'live comes after the kept output');
  assert.equal(spawned[0]!.pty.written.length, 0, 'no delayed agent command typed after join');
});

test(
  'a connection that breaks: the terminal stays, a page sees each byte once, and no end is written',
  posix,
  async (t) => {
    const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
    const { spawned, loadPty } = fakeNodePty();
    const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
    t.after(() => host.close());
    let launchd: () => void = () => {};
    let asked = 0;
    const terminals = makeTerminals({
      ensureRunning: async () => {},
      // launchd's answer is held back, and the first is none at all: that proves nothing.
      isAlive: () =>
        asked++ ? Promise.resolve(true) : new Promise((_, no) => (launchd = () => no(new Error('busy')))),
      retryDelaysMs: [5],
    });
    t.after(() => terminals.leave());
    const { id } = await terminals.open({ folder: 'home' }, 'dashboard');
    const { pty } = spawned[0]!;
    const heard = await (await makePage(t, store, terminals)).show(id);
    pty.emit('one ');
    await until(() => heard.includes('one '), 'shown');

    host.dropClient();
    await until(() => heard.includes('{"rejoining":true}'), 'the page hears it');
    assert.equal((await terminals.list()).rejoining, true);
    assert.deepEqual(
      (await terminals.list()).terminals.map((x) => x.id),
      [id],
      'the entry stays',
    );
    await assert.rejects(terminals.open({ folder: 'home' }, 'dashboard'), /joining its terminals again/);
    pty.emit('two ');
    launchd();
    await until(() => heard.includes('{"rejoining":false}'), 'joined again');
    pty.emit('three');
    await until(() => heard.join('').includes('three'), 'live again');
    assert.equal(heard.filter((x) => !x.startsWith('{')).join(''), 'one two three');
    assert.deepEqual(endsOf(store), []);
  },
);

test('bytes a page has seen but the host has no word of are not shown again', posix, async (t) => {
  const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
  t.after(() => host.close());
  const base = createSocketHostLink({
    socketPath,
    secretPath,
    ensureRunning: async () => {},
    isAlive: async () => true,
  });
  let deaf = true;
  const terminals = makeTerminals(
    { ensureRunning: async () => {}, isAlive: async () => true },
    {
      startHost: (hear) => {
        const link = base(hear);
        return { ...link, send: (m) => (deaf && m.type === 'taken' ? undefined : link.send(m)) };
      },
    },
  );
  t.after(() => terminals.leave());
  const { id } = await terminals.open({ folder: 'home' }, 'dashboard');
  const heard = await (await makePage(t, store, terminals)).show(id);
  spawned[0]!.pty.emit('one ');
  await until(() => heard.includes('one '), 'shown');
  deaf = false;
  host.dropClient();
  await until(() => heard.includes('{"rejoining":false}'), 'joined again');
  spawned[0]!.pty.emit('two');
  await until(() => heard.join('').includes('two'), 'live again');
  assert.equal(heard.filter((x) => !x.startsWith('{')).join(''), 'one two');
});

test(
  'a replaced service writes no end and opens nothing; another host, or no process, does write one',
  posix,
  async (t) => {
    const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
    const { loadPty } = fakeNodePty();
    let host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
    t.after(() => host.close());
    let runs = true;
    const place = { ensureRunning: async () => {}, isAlive: async () => runs, retryDelaysMs: [10] };
    const first = makeTerminals(place);
    const { id } = await first.open({ folder: 'home' }, 'dashboard');

    const second = makeTerminals(place);
    t.after(() => second.leave());
    await second.join();
    await until(async () => (await first.list()).terminals.length === 0, 'the first one let go');
    assert.equal((await second.list()).terminals[0]!.id, id);
    await assert.rejects(first.open({ folder: 'home' }, 'dashboard'), /stopping/);
    assert.deepEqual(endsOf(store), []);

    await host.close();
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual(endsOf(store), [], 'launchd still says that it runs');
    host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
    await until(() => endsOf(store).length === 1, 'another host has it no more');
    assert.equal(endsOf(store)[0]!.exitCode, null);

    await until(async () => !(await second.list()).rejoining, 'joined the new host');
    await second.open({ folder: 'home' }, 'dashboard');
    runs = false;
    await host.close();
    await until(() => endsOf(store).length === 2, 'the job has no process');
    assert.deepEqual(listOpenTerminals(store.db), []);
  },
);

test('an exit handed over twice is in the ledger once', posix, async (t) => {
  const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
  t.after(() => host.close());
  const place = { ensureRunning: async () => {}, isAlive: async () => true };
  const first = makeTerminals(place, {
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      // Killed right after the ledger had it: the host never hears.
      close: (x) => {
        recordTerminalClosed(store, x);
        return new Promise(() => {});
      },
    },
  });
  await first.open({ folder: 'home' }, 'dashboard');
  spawned[0]!.pty.exit(3);
  await until(() => endsOf(store).length === 1, 'written');
  assert.equal(listOpenTerminals(store.db)[0]!.ended, true);

  const second = makeTerminals(place);
  t.after(() => second.leave());
  await second.join();
  await until(() => listOpenTerminals(store.db).length === 0, 'the id is gone');
  assert.deepEqual((await second.list()).terminals, []);
  assert.deepEqual(
    endsOf(store).map((e) => e.exitCode),
    [3],
  );
});

test(
  "an agent's state after a join: its title and since when it is quiet, or ended when the shell is back",
  posix,
  async (t) => {
    const { socketPath, secretPath, makeTerminals } = makeEnv(t);
    const { spawned, loadPty } = fakeNodePty();
    let now = Date.now();
    const clock = () => now;
    const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30, frontMs: 1, clock });
    t.after(() => host.close());
    const place = { ensureRunning: async () => {}, isAlive: async () => true };
    const env = { SHELL: '/bin/sh' };
    const first = makeTerminals(place, { clock, env });
    await first.open({ folder: 'home', agent: 'claude' }, 'dashboard');
    const { pty } = spawned[0]!;
    pty.process = 'claude';
    pty.emit('\x1b]0;Invented task\x07');
    const wrote = now;
    await until(async () => (await first.list()).terminals[0]!.says?.line === 'Invented task', 'said');
    await new Promise((done) => setTimeout(done, 50));
    await first.leave();
    now += 120_000;

    const second = makeTerminals(place, { clock, env });
    await second.join();
    assert.deepEqual((await second.list()).terminals[0]!.says, { state: 'quiet', since: wrote, line: 'Invented task' });
    await second.leave();
    pty.process = 'sh';
    pty.emit('$ ');
    await new Promise((done) => setTimeout(done, 50));
    const third = makeTerminals(place, { clock, env });
    t.after(() => third.leave());
    await third.join();
    assert.deepEqual((await third.list()).terminals[0]!.says, { state: 'ended' });
  },
);

test(
  'only the admin token ends every terminal, and the answer comes once each end is in the ledger',
  posix,
  async (t) => {
    const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
    const { spawned, loadPty } = fakeNodePty();
    const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
    t.after(() => host.close());
    const terminals = makeTerminals({ ensureRunning: async () => {}, isAlive: async () => true }, { endWaitMs: 300 });
    t.after(() => terminals.leave());
    const { ask } = await makePage(t, store, terminals);
    await terminals.open({ folder: 'home' }, 'dashboard');
    await terminals.open({ folder: 'home' }, 'dashboard');

    assert.equal((await ask('POST', '/end')).status, 403, 'the page may not');
    assert.equal((await ask('GET', '/end', TOKEN)).status, 404);
    assert.equal((await ask('GET', '', TOKEN)).status, 403, 'the admin token still sees none');
    assert.equal((await terminals.list()).terminals.length, 2);

    // One that does not end: no success is claimed and no end invented.
    spawned[0]!.pty.exit(0);
    assert.equal((await ask('POST', '/end', TOKEN)).status, 400);
    assert.equal(endsOf(store).length, 1);
    await assert.rejects(terminals.open({ folder: 'home' }, 'dashboard'), /stopping/);

    setTimeout(() => spawned[1]!.pty.exit(129), 50);
    assert.equal((await ask('POST', '/end', TOKEN)).status, 200);
    assert.deepEqual(
      endsOf(store)
        .map((e) => e.exitCode)
        .sort(),
      [0, 129],
    );
  },
);

test(
  'B-618: pasting over 256 KB while NERV joins again tells that terminal once, with none of what was typed kept',
  posix,
  async (t) => {
    const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
    const { spawned, loadPty } = fakeNodePty();
    const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
    t.after(() => host.close());
    let release: () => void = () => {};
    let hold = false;
    let readyCount = 0;
    const logs: string[] = [];
    const linkFactory = createSocketHostLink({
      socketPath,
      secretPath,
      ensureRunning: async () => {},
      isAlive: () => (hold ? new Promise<boolean>((done) => (release = () => done(true))) : Promise.resolve(true)),
      retryDelaysMs: [5],
      onLog: (line) => logs.push(line),
    });
    const terminals = makeTerminals(
      { ensureRunning: async () => {}, isAlive: async () => true },
      {
        startHost: (hear) =>
          linkFactory((e) => {
            if (e.type === 'ready') readyCount++;
            hear(e);
          }),
      },
    );
    t.after(() => terminals.leave());
    const { id: first } = await terminals.open({ folder: 'home' }, 'dashboard');
    const { id: second } = await terminals.open({ folder: 'home' }, 'dashboard');
    const { ask, show } = await makePage(t, store, terminals);
    const ticketRes = await ask('POST', `/${first}/ticket`);
    const origin = new URL(ticketRes.url).origin;
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const heardFirst: string[] = [];
    const url = `${origin.replace('http', 'ws')}/terminal?ticket=${ticket}`;
    const client = new WebSocket(url, { headers: { origin } });
    t.after(() => client.terminate());
    client.on('message', (d) => heardFirst.push(String(d)));
    await until(() => heardFirst.includes('{"live":true}'), 'first page connected');
    const heardSecond = await show(second);

    const readyBefore = readyCount;
    hold = true;
    host.dropClient();
    await until(() => heardFirst.includes('{"rejoining":true}'), 'rejoining');
    const secret = 'invented-secret-input-';
    const chunk = Buffer.from(secret.repeat(Math.ceil((32 * 1024) / secret.length)).slice(0, 32 * 1024));
    for (let i = 0; i < 10; i++) client.send(chunk);
    await until(() => heardFirst.includes('{"inputLost":true}'), 'first terminal hears inputLost');
    hold = false;
    release();
    await until(() => heardFirst.includes('{"rejoining":false}') && readyCount > readyBefore, 'joined again');
    client.send(Buffer.from('after'));
    await until(() => spawned[0]!.pty.written.some((b) => b.toString() === 'after'), 'typing resumes');
    assert.deepEqual(
      heardFirst.filter((m) => m === '{"inputLost":true}'),
      ['{"inputLost":true}'],
      'told once per join, not again',
    );
    assert.equal(
      heardSecond.some((m) => m.includes('inputLost')),
      false,
      'the other terminal was not affected',
    );
    assert.deepEqual(
      spawned[0]!.pty.written.map((b) => b.toString()),
      ['after'],
      'the dropped paste never reached the shell',
    );
    const sorties = store.ledger.sorties(10) as { id: string }[];
    const dump = JSON.stringify({
      heardFirst,
      heardSecond,
      logs,
      sorties,
      events: sorties.flatMap((s) => store.ledger.events(s.id)),
    });
    assert.ok(!dump.includes(secret), 'what was typed never appears in an event, log or ledger');
  },
);

test('a device removed while no service runs cannot join its terminal again; the others can', posix, async (t) => {
  const { home, store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
  t.after(() => host.close());
  const place = { ensureRunning: async () => {}, isAlive: async () => true };
  const deviceFile = join(home, 'devices.json');
  const first = makeTerminals(place);
  const before = await makePage(t, store, first, deviceFile);
  const removed = await before.pair('Old phone');
  const kept = await before.pair('Phone');
  const { id } = await first.open({ folder: 'home' }, 'Old phone');
  await before.show(id, removed);
  spawned[0]!.pty.emit('kept');
  await first.leave();

  const book = new DeviceBook(() => TOKEN, deviceFile);
  assert.ok(book.revoke(book.list().find((d) => d.name === 'Old phone')!.id));

  const second = makeTerminals(place);
  t.after(() => second.leave());
  await second.join();
  const after = await makePage(t, store, second, deviceFile);
  for (const [method, path] of [
    ['GET', ''],
    ['POST', `/${id}/ticket`],
    ['DELETE', `/${id}`],
  ] as const)
    assert.equal((await after.ask(method, path, removed)).status, 401, `${method} ${path}`);
  assert.ok((await after.show(id, kept)).join('').includes('kept'), 'the terminal itself went on');
});
