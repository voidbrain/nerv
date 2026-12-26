// F-174-T72: which way of stopping NERV ends the terminals and which leaves them (docs/decisions/terminal-host-job.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedPromotionService, PROMOTION_MARKER_FILE } from '../src/coordinator-promote.ts';
import { executeManualUpdate } from '../src/manual-update.ts';
import { applyService, planService } from '../src/node-lifecycle-execution.ts';
import { HAND_STARTED_RUNNING, serviceCommand } from '../src/service.ts';
import type { TerminalEnds } from '../src/terminal-end.ts';
import { applyDrained } from '../src/update-drain.ts';
import { serviceFixture } from './mac-service-fixture.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

function recorded() {
  const order: string[] = [];
  const ends: TerminalEnds = {
    before: async () => void order.push('ask the service to end them'),
    after: async (forGood) => void order.push(forGood ? 'end the host for good' : 'end the host'),
  };
  return { order, ends };
}

test('nerv service stop and uninstall end them; start, status and restart leave them', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-stop-paths-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const by = async (action: string) => {
    const { order, ends } = recorded();
    await serviceCommand(action, home, (a) => void order.push(a), {}, ends);
    return order;
  };
  assert.deepEqual(await by('stop'), ['ask the service to end them', 'stop', 'end the host']);
  assert.deepEqual(await by('uninstall'), ['ask the service to end them', 'uninstall', 'end the host for good']);
  for (const action of ['start', 'status', 'restart']) assert.deepEqual(await by(action), [action]);
  writeFileSync(join(home, PROMOTION_MARKER_FILE), '{}');
  assert.deepEqual(await by('stop'), ['ask the service to end them', 'stop', 'end the host'], 'also mid-promotion');
});

const mac = { skip: process.platform === 'darwin' ? false : 'launchctl' };

test(
  'a stop of a service that is not loaded still ends the terminals; one that stays loaded is refused',
  mac,
  async (t) => {
    // Its own launchctl, first in PATH, and its own LaunchAgents folder: the real ones are never reached.
    const root = mkdtempSync(join(tmpdir(), 'nerv-stop-launchctl-'));
    const { PATH, HOME } = process.env;
    t.after(() => {
      Object.assign(process.env, { PATH, HOME });
      rmSync(root, { recursive: true, force: true });
    });
    const home = join(root, '.nerv');
    mkdirSync(join(root, 'Library/LaunchAgents'), { recursive: true });
    mkdirSync(home);
    writeFileSync(join(root, 'Library/LaunchAgents/io.nerv.agent.plist'), 'invented');
    Object.assign(process.env, { PATH: `${root}:${PATH}`, HOME: root });
    const stop = async (bootout: number, print: number) => {
      writeFileSync(
        join(root, 'launchctl'),
        `#!/bin/sh\necho "$1" >> '${root}/asked'\ncase $1 in bootout) exit ${bootout};; print) exit ${print};; esac\nexit 64\n`,
        { mode: 0o755 },
      );
      rmSync(join(root, 'asked'), { force: true });
      const { order, ends } = recorded();
      const failed = await serviceCommand('stop', home, undefined, {}, ends).then(
        () => undefined,
        (e: Error) => e.message,
      );
      return { order, failed, asked: readFileSync(join(root, 'asked'), 'utf8').trim().split('\n') };
    };
    const both = ['ask the service to end them', 'end the host'];
    assert.deepEqual(await stop(0, 0), { order: both, failed: undefined, asked: ['bootout'] });
    assert.deepEqual(await stop(3, 113), { order: both, failed: undefined, asked: ['bootout', 'print'] });
    for (const print of [0, 1]) {
      const { order, failed } = await stop(5, print);
      assert.match(failed ?? '', /launchctl failed/, 'still loaded, or launchd does not say');
      assert.deepEqual(order, both.slice(0, 1), 'the host of a service that may still run is left alone');
    }
  },
);

test("an owner's lifecycle stop and uninstall end them, the updater's own stop does not", supported, async () => {
  const f = serviceFixture();
  try {
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    f.setManager(true);
    const { order, ends } = recorded();
    f.setBeforeCommand((step: string) => void order.push(step));
    const stop = await planService(f.host, 'stop');
    assert.equal((await applyDrained(f.host, stop, stop.digest, {}, ends)).state, 'completed');
    assert.deepEqual(order, ['ask the service to end them', 'unregister', 'end the host']);

    order.length = 0;
    const uninstall = await planService(f.host, 'uninstall');
    assert.equal((await applyDrained(f.host, uninstall, uninstall.digest, {}, ends)).state, 'completed');
    assert.equal(order.at(-1), 'end the host for good');
  } finally {
    f.close();
  }

  const running = 'Stop the selected service and descendants first.';
  const before = { revision: 'a'.repeat(40), registration: 'owned', runtime: 'owned', pids: [1] };
  const given: [string, number][] = [];
  const result = await executeManualUpdate(
    {
      resolveUpdate: async () => ({ status: 'update-available', availableRevision: 'b'.repeat(40) }) as never,
      lifecycleHost: () => ({ context: f.host.context, inspect: async () => before }) as never,
      stopFirst: true,
      plan: async (_host, action) =>
        ({ action, before, digest: 'd', blockers: action === 'update' && !given.length ? [running] : [] }) as never,
      applyPlan: async (...args) => {
        given.push([args[1].action, args.length]);
        return { state: 'completed', steps: [] } as never;
      },
    },
    { revision: 'b'.repeat(40) },
  );
  assert.equal(given[0]?.[0], 'stop', JSON.stringify(result));
  // applyService's sixth argument is the step that ends the terminals.
  assert.ok(given.every(([, n]) => n < 6));
});

test('kaji promote ends them before the store is swapped', async () => {
  const { order, ends } = recorded();
  let running = true;
  await installedPromotionService('/nonexistent', {
    service: (action) => {
      order.push(action);
      running = false;
    },
    answering: async () => running,
    sleep: async () => {},
    ends,
  }).stop();
  assert.deepEqual(order, ['ask the service to end them', 'stop', 'end the host']);
});

async function fakeNerv(token: string) {
  const requests: string[] = [];
  let onStatus: (() => void) | undefined;
  let closed = false;
  const server = createServer((req, res) => {
    requests.push(`${req.method ?? ''} ${req.url ?? ''}`);
    if (req.url === '/api/status' && req.headers.authorization === `Bearer ${token}`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: 'NERV Agency' }));
      onStatus?.();
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Authentication required.' }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  };
  return {
    port,
    requests,
    setOnStatus: (fn?: () => void) => {
      onStatus = fn;
    },
    close,
  };
}

test('B-619: service stop reports a hand-started NERV, waits briefly for stop, else stays quiet', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-stop-hand-'));
  const token = 'n'.repeat(32);
  const nerv = await fakeNerv(token);
  t.after(async () => {
    await nerv.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: nerv.port }));
  writeFileSync(join(home, 'token'), token + '\n', { mode: 0o600 });
  const noopEnds: TerminalEnds = { before: async () => {}, after: async () => {} };

  // 1. A NERV started by hand still answers after stop: one plain line, nothing ended.
  const said: string[] = [];
  const stillUp = await serviceCommand('stop', home, () => {}, {}, noopEnds, {
    deadlineMs: 120,
    intervalMs: 20,
    say: (line) => void said.push(line),
  });
  assert.equal(stillUp, false);
  assert.deepEqual(said, [HAND_STARTED_RUNNING]);
  assert.ok(nerv.requests.length > 0 && nerv.requests.every((r) => r === 'GET /api/status'));
  const stillAnswering = await fetch(`http://127.0.0.1:${nerv.port}/api/status`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(stillAnswering.status, 200, 'stop never ends the hand-started NERV itself');
  await stillAnswering.body?.cancel();

  // Another data home's NERV (different token -> 401) does not trigger the line.
  writeFileSync(join(home, 'token'), 'x'.repeat(32) + '\n', { mode: 0o600 });
  said.length = 0;
  const otherHome = await serviceCommand('stop', home, () => {}, {}, noopEnds, {
    deadlineMs: 2000,
    intervalMs: 20,
    say: (line) => void said.push(line),
  });
  assert.equal(otherHome, true);
  assert.equal(said.length, 0);
  writeFileSync(join(home, 'token'), token + '\n', { mode: 0o600 });

  // 2. The stopped service ends a moment later: returns once gone and prints no line.
  nerv.setOnStatus(() => {
    nerv.setOnStatus(undefined);
    void nerv.close();
  });
  said.length = 0;
  const started = Date.now();
  const stoppedSoon = await serviceCommand('stop', home, () => {}, {}, noopEnds, {
    deadlineMs: 2000,
    intervalMs: 20,
    say: (line) => void said.push(line),
  });
  assert.equal(stoppedSoon, true);
  assert.equal(said.length, 0);
  assert.ok(Date.now() - started < 1500, 'returns as soon as the service stops answering');

  // 3. Nothing runs: quiet and fast, as before.
  said.length = 0;
  const alreadyOff = await serviceCommand('stop', home, () => {}, {}, noopEnds, {
    deadlineMs: 2000,
    intervalMs: 20,
    say: (line) => void said.push(line),
  });
  assert.equal(alreadyOff, true);
  assert.equal(said.length, 0);
});

test('B-619: macOS launchctl bootout (113) reports a hand-started NERV and leaves it running', mac, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-stop-mac-hand-'));
  const { PATH, HOME } = process.env;
  const token = 'm'.repeat(32);
  const nerv = await fakeNerv(token);
  t.after(async () => {
    Object.assign(process.env, { PATH, HOME });
    await nerv.close();
    rmSync(root, { recursive: true, force: true });
  });
  const home = join(root, '.nerv');
  mkdirSync(join(root, 'Library/LaunchAgents'), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(root, 'Library/LaunchAgents/io.nerv.agent.plist'), 'invented');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: nerv.port }));
  writeFileSync(join(home, 'token'), token + '\n', { mode: 0o600 });
  writeFileSync(
    join(root, 'launchctl'),
    `#!/bin/sh\necho "$1" >> '${root}/asked'\ncase $1 in bootout) exit 3;; print) exit 113;; esac\nexit 64\n`,
    { mode: 0o755 },
  );
  Object.assign(process.env, { PATH: `${root}:${PATH}`, HOME: root });
  const said: string[] = [];
  const { ends } = recorded();
  const ok = await serviceCommand('stop', home, undefined, {}, ends, {
    deadlineMs: 120,
    intervalMs: 20,
    say: (line) => void said.push(line),
  });
  assert.equal(ok, false);
  assert.deepEqual(said, [HAND_STARTED_RUNNING]);
  assert.deepEqual(readFileSync(join(root, 'asked'), 'utf8').trim().split('\n'), ['bootout', 'print']);
  const stillUp = await fetch(`http://127.0.0.1:${nerv.port}/api/status`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(stillUp.status, 200);
  await stillUp.body?.cancel();
});
