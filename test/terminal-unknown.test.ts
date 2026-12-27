import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, fakeNodePty, until } from './fixtures/terminal-host.ts';
import { TERMINAL_PROTOCOL, connectChannel, readSecret } from '../src/terminal-channel.ts';
import { HOST_KIND_MODES, HOST_KINDS, startHostServer } from '../src/terminal-host-server.ts';
import { saveOpenTerminal } from '../src/terminal-layout.ts';
import { recordTerminalOpen } from '../src/terminal-ledger.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };

test('unknown terminal at join goes on, is named with Close, logged once, and never shown', posix, async (t) => {
  const { home, store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  const host = await startHostServer({ socketPath, secretPath, loadPty, hangUpMs: 30 });
  t.after(() => host.close());

  const rogue = await connectChannel({
    socketPath,
    secret: readSecret(secretPath),
    protocol: TERMINAL_PROTOCOL,
    kinds: HOST_KIND_MODES,
  });
  rogue.channel.listen(
    () => {},
    () => {},
  );
  const rogueId = '00000000-0000-4000-8000-000000000bad';
  const rogueNote = JSON.stringify({
    folder: 'home',
    label: 'Fake',
    path: home,
    device: 'x',
    started: 'now',
    sortieId: 'fake',
    mains: {},
  });
  rogue.channel.sendJson(HOST_KINDS.open, {
    id: rogueId,
    cwd: home,
    command: ['/bin/sh'],
    env: {},
    cols: 80,
    rows: 24,
    note: rogueNote,
  });
  await until(() => spawned.length === 1, 'rogue opened');
  rogue.channel.destroy();

  const terminals = makeTerminals({ ensureRunning: async () => {}, isAlive: async () => true });
  t.after(() => terminals.leave());
  await terminals.join();

  const listed = await terminals.list();
  assert.equal(listed.terminals.length, 1);
  assert.equal(listed.terminals[0]!.id, rogueId);
  assert.equal(listed.terminals[0]!.unknown, true);
  assert.notEqual(listed.terminals[0]!.label, 'Fake', 'rogue note is never trusted');
  assert.throws(() => terminals.ticket(rogueId, 'session-1'), /is not shown/);
  await assert.rejects(() => terminals.dropped(rogueId, { name: 'a.txt', size: 1, modified: 1 }));

  const sorties = store.ledger.sorties(10) as { id: string }[];
  assert.ok(sorties.some((s) => store.ledger.events(s.id).some((e) => e.kind === 'terminal.unknown')));

  terminals.close(rogueId);
  spawned[0]!.pty.exit(0);
  await until(async () => (await terminals.list()).terminals.length === 0, 'unknown terminal closed');
});

test('host of another protocol number is listed and closed through base; new openings refused', posix, async (t) => {
  const { home, store, socketPath, secretPath, makeTerminals } = makeEnv(t);
  const { spawned, loadPty } = fakeNodePty();
  let hostAlive = true;
  const oldHost = await startHostServer({
    socketPath,
    secretPath,
    loadPty,
    protocol: TERMINAL_PROTOCOL + 1,
    hangUpMs: 30,
    onExit: () => {
      hostAlive = false;
    },
  });
  t.after(() => oldHost.close());

  const id = '00000000-0000-4000-8000-000000000022';
  const sortieId = recordTerminalOpen(store.ledger, { folder: home, label: 'Home', device: 'dashboard' });
  saveOpenTerminal(store.db, {
    id,
    sortieId,
    folder: home,
    device: 'dashboard',
    started: '2026-12-25T10:00:00.000Z',
    mains: {},
    label: 'Home',
  });
  const oldClient = await connectChannel({
    socketPath,
    secret: readSecret(secretPath),
    protocol: TERMINAL_PROTOCOL + 1,
    kinds: HOST_KIND_MODES,
  });
  oldClient.channel.listen(
    () => {},
    () => {},
  );
  const note = JSON.stringify({
    folder: 'home',
    label: 'Home',
    path: home,
    device: 'dashboard',
    started: '2026-12-25T10:00:00.000Z',
    sortieId,
    mains: {},
  });
  oldClient.channel.sendJson(HOST_KINDS.open, {
    id,
    cwd: home,
    command: ['/bin/sh'],
    env: {},
    cols: 80,
    rows: 24,
    note,
  });
  await until(() => spawned.length === 1, 'old terminal opened');
  oldClient.channel.destroy();

  const terminals = makeTerminals({ ensureRunning: async () => {}, isAlive: async () => hostAlive });
  t.after(() => terminals.leave());
  await terminals.join();

  const listed = await terminals.list();
  assert.equal(listed.protocolMismatch, true);
  assert.equal(listed.terminals.length, 1);
  assert.equal(listed.terminals[0]!.id, id);
  assert.equal(listed.terminals[0]!.otherProtocol, true);
  assert.throws(() => terminals.ticket(id, 's'), /cannot be shown/i);
  await assert.rejects(() => terminals.open({ folder: 'home' }, 'dashboard'), /older terminal host/);

  terminals.close(id);
  spawned[0]!.pty.exit(0);
  await until(() => store.ledger.events(sortieId).some((e) => e.kind === 'terminal.closed'), 'old-protocol exit');
});
