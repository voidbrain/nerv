import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, fakeNodePty, until } from './fixtures/terminal-host.ts';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TERMINAL_PROTOCOL, connectChannel, readSecret } from '../src/terminal-channel.ts';
import { HOST_KIND_MODES, HOST_KINDS, startHostServer, type HostServerHandle } from '../src/terminal-host-server.ts';
import { listOpenTerminals } from '../src/terminal-layout.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };

test(
  'last shell ends while no service runs: 2m later output & exit arrive, then 1m idle and 24h cap',
  posix,
  async (t) => {
    const { store, socketPath, secretPath, makeTerminals } = makeEnv(t);
    let now = 1_000_000;
    let hostExited = false;
    const { spawned, loadPty } = fakeNodePty();
    const host = await startHostServer({
      socketPath,
      secretPath,
      loadPty,
      clock: () => now,
      idleMs: 60_000,
      maxWaitMs: 24 * 60 * 60_000,
      onExit: () => {
        hostExited = true;
      },
    });
    t.after(() => host.close());
    const opts = { ensureRunning: async () => {}, isAlive: async () => !hostExited };

    const first = makeTerminals(opts);
    await first.open({ folder: 'home' }, 'dashboard');
    await first.leave();

    spawned[0]!.pty.emit('final-output\n');
    spawned[0]!.pty.exit(7);

    now += 2 * 60_000;
    host.checkIdle();
    assert.equal(hostExited, false, 'host stays alive while output and exit wait');

    const second = makeTerminals(opts);
    t.after(() => second.leave());
    await second.join();
    const [sortie] = store.ledger.sorties(5) as { id: string }[];
    await until(
      () => store.ledger.events(sortie!.id).some((e) => e.kind === 'terminal.closed'),
      'terminal.closed in ledger',
    );
    const closedEvents = store.ledger.events(sortie!.id).filter((e) => e.kind === 'terminal.closed');
    assert.equal(closedEvents.length, 1);
    const payload = closedEvents[0]!.payload as Record<string, unknown>;
    assert.equal(payload.exitCode, 7);
    assert.equal(payload.bytesOut, 'final-output\n'.length);

    await until(() => listOpenTerminals(store.db).length === 0, 'db cleared');
    await new Promise((done) => setTimeout(done, 30));
    now += 60_000;
    host.checkIdle();
    await until(() => hostExited, 'host ended after 1 minute idle');

    // Untaken exit waits at most 24 hours.
    const capRoot = realpathSync(mkdtempSync(join(tmpdir(), 'c-')));
    t.after(() => rmSync(capRoot, { recursive: true, force: true }));
    let capNow = 5_000_000;
    let capExited = false;
    const capPty = fakeNodePty();
    const capHost = await startHostServer({
      socketPath: join(capRoot, 'host.sock'),
      secretPath: join(capRoot, 'secret'),
      loadPty: capPty.loadPty,
      clock: () => capNow,
      idleMs: 60_000,
      maxWaitMs: 24 * 60 * 60_000,
      onExit: () => {
        capExited = true;
      },
    });
    t.after(() => capHost.close());
    const ch = await connectChannel({
      socketPath: join(capRoot, 'host.sock'),
      secret: readSecret(join(capRoot, 'secret')),
      protocol: TERMINAL_PROTOCOL,
      kinds: HOST_KIND_MODES,
    });
    ch.channel.listen(
      () => {},
      () => {},
    );
    ch.channel.sendJson(HOST_KINDS.open, {
      id: '00000000-0000-4000-8000-000000000099',
      cwd: capRoot,
      command: ['/bin/sh'],
      env: {},
      cols: 80,
      rows: 24,
    });
    await until(() => capPty.spawned.length === 1, 'spawned');
    ch.channel.destroy();
    capPty.spawned[0]!.pty.exit(0);
    capNow += 23 * 60 * 60_000 + 59 * 60_000;
    capHost.checkIdle();
    assert.equal(capExited, false, 'still waiting before 24 hours');
    capNow += 60_000;
    capHost.checkIdle();
    await until(() => capExited, 'ended at 24-hour limit');
  },
);

test('an opening that crosses with the goodbye of an idle host opens in the next host', posix, async (t) => {
  const { socketPath, secretPath, makeTerminals } = makeEnv(t);
  let now = 1_000_000;
  let hostNum = 0;
  let current: HostServerHandle | undefined;
  let currentAlive = false;
  const ptys = fakeNodePty();
  const startNext = async () => {
    if (currentAlive) return;
    hostNum++;
    currentAlive = true;
    current = await startHostServer({
      socketPath,
      secretPath,
      loadPty: ptys.loadPty,
      clock: () => now,
      idleMs: 60_000,
      onExit: () => {
        currentAlive = false;
      },
    });
  };
  t.after(() => current?.close());
  await startNext();

  const terminals = makeTerminals({
    ensureRunning: startNext,
    isAlive: async () => currentAlive,
    retryDelaysMs: [15, 30],
  });
  t.after(() => terminals.leave());
  await terminals.join();
  assert.equal(hostNum, 1);

  now += 60_000;
  current!.checkIdle();
  const { id } = await terminals.open({ folder: 'home' }, 'dashboard');
  assert.equal(hostNum, 2, 'opening retried on a new host');
  assert.equal((await terminals.list()).terminals[0]!.id, id);
});
