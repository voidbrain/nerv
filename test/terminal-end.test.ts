// F-174-T72: the terminal host as a job of its own, with real shells: it runs from its copy, outlives the service, is
// started again after its end, and goes with `nerv service stop` and uninstall. launchd is a stand-in; with
// NERV_REAL_LAUNCHD=1 it is the real one, under a label and a home of this test's own.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { macProbes } from '../src/apps-state.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { terminalEnds } from '../src/terminal-end.ts';
import { startLaunchdHost } from '../src/terminal-host-link.ts';
import { askHostJob, hostPlistPath, hostSocketPath, terminalsDir } from '../src/terminal-launchd.ts';
import { listOpenTerminals } from '../src/terminal-layout.ts';
import { recordTerminalClosed, recordTerminalOpen } from '../src/terminal-ledger.ts';
import { Terminals } from '../src/terminals.ts';
import { fakeLaunchd } from './fixtures/fake-launchd.ts';
import { openStore } from './fixtures/open-terminals.ts';
import { endsOf, TOKEN, until } from './fixtures/terminal-host.ts';

const mac = { skip: process.platform === 'darwin' ? false : 'node-pty ships no Linux program; NERV compiles none' };
const REAL = process.env.NERV_REAL_LAUNCHD === '1';
const ROOT = fileURLToPath(new URL('..', import.meta.url));

const alive = (pid: number) => spawnSync('/bin/kill', ['-0', String(pid)]).status === 0;

/** A home of its own, launchd, and services on it; each shell writes its pid down and ignores the hang-up. */
function place(t: TestContext) {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'u')));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  const fake = fakeLaunchd();
  const run = REAL ? macProbes.run : fake.run;
  const job = { label: `com.voidbrain.nerv-test-${process.pid}-${Date.now()}`, userHome, run };
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const pids = join(userHome, 'pids');
  const shells = () => (existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : []);
  t.after(async () => {
    if (REAL) await run('/bin/launchctl', ['bootout', `gui/${process.getuid!()}/${job.label}`]);
    fake.stop();
    for (const pid of shells()) if (alive(pid)) process.kill(pid, 'SIGKILL');
    store.close();
    rmSync(userHome, { recursive: true, force: true });
  });
  const service = () =>
    new Terminals({
      folders: () => [{ id: 'home', label: 'Home', path: userHome }],
      record: {
        open: async (x) => recordTerminalOpen(store.ledger, x),
        close: async (x) => recordTerminalClosed(store, x),
      },
      open: openStore(store.db),
      lasting: true,
      startHost: startLaunchdHost({ home, sourceRoot: ROOT, ...job }),
      guard: () => ['/bin/sh', '-c', `trap '' HUP; echo $$ >> '${pids}'; while :; do sleep 0.1; done`],
    });
  const ends = (installed = true) => terminalEnds(home, { ...job, installed: () => installed, say: assert.fail });
  const pid = async () => (await askHostJob(run, process.getuid!(), job.label)).pid;
  return { home, store, service, ends, shells, pid, asked: fake.asked };
}

test('the host runs from its copy, outlives a service, and is loaded again after its own end', mac, async (t) => {
  const p = place(t);
  const first = p.service();
  await first.join();
  assert.equal(await p.pid(), undefined, 'no host before the first terminal');
  const { id } = await first.open({ folder: 'home' }, 'dashboard');
  await until(() => p.shells().length === 1, 'the shell runs');
  const host = await p.pid();
  assert.ok(host);
  const copy = readdirSync(terminalsDir(p.home)).filter((n) => n.startsWith('host-'));
  assert.equal(copy.length, 1);
  assert.match(readFileSync(hostPlistPath(p.home), 'utf8'), new RegExp(`${copy[0]}/src/terminal-host-server.ts`));
  await first.leave();

  const second = p.service();
  await second.join();
  assert.equal(await p.pid(), host, 'the same host');
  assert.equal((await second.list()).terminals[0]!.id, id);
  // It ends by a crash: launchd keeps the job loaded, without a process.
  process.kill(host, 'SIGKILL');
  await until(() => endsOf(p.store).length === 1, 'launchd says that it has no process');
  assert.equal(endsOf(p.store)[0]!.exitCode, null);
  await second.open({ folder: 'home' }, 'dashboard');
  const next = await p.pid();
  assert.ok(next && next !== host, 'loaded again');
  await second.leave();
  await p.ends().after(true);
});

test('nerv service stop: the service writes every end, and no shell, host or socket is left', mac, async (t) => {
  const p = place(t);
  const terminals = p.service();
  const server = makeServer(p.store, TOKEN, { terminals });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  writeFileSync(join(p.home, 'token'), TOKEN + '\n', { mode: 0o600 });
  writeFileSync(
    join(p.home, 'config.json'),
    JSON.stringify({
      port,
      language: 'en',
      timeZone: 'UTC',
      base: { id: 'FIXTURE-01', name: 'Fixture' },
      models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'invented' } },
    }),
  );
  await terminals.open({ folder: 'home' }, 'dashboard');
  await terminals.open({ folder: 'home' }, 'dashboard');
  await until(() => p.shells().length === 2, 'both run');

  await p.ends(false).before();
  assert.equal(endsOf(p.store).length, 0, 'a service in the foreground is not stopped by the command, so nothing ends');
  await p.ends().before();
  assert.deepEqual(
    endsOf(p.store).map((e) => e.exitCode === null),
    [false, false],
    'both ends, with their codes, before the service stops',
  );
  await terminals.leave();
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
  await p.ends().after(false);
  assert.equal(p.shells().some(alive), false);
  assert.equal(await p.pid(), undefined);
  assert.equal(existsSync(hostSocketPath(p.home)), false);
  assert.deepEqual(listOpenTerminals(p.store.db), []);
});

test('a stop without a service ends the shells and keeps their exits; uninstall leaves nothing', mac, async (t) => {
  const p = place(t);
  const first = p.service();
  await first.open({ folder: 'home' }, 'dashboard');
  await until(() => p.shells().length === 1, 'it runs');
  await first.leave();
  await p.ends().after(false);
  assert.equal(p.shells().some(alive), false);
  assert.ok(await p.pid(), 'the host waits with the exit');

  const second = p.service();
  await second.join();
  await until(() => endsOf(p.store).length === 1, 'the next service writes it');
  assert.notEqual(endsOf(p.store)[0]!.exitCode, null);
  await second.open({ folder: 'home' }, 'dashboard');
  await until(() => p.shells().length === 2, 'it runs');
  await second.leave();
  await p.ends().after(true);
  assert.equal(p.shells().some(alive), false);
  assert.equal(await p.pid(), undefined);
  assert.equal(existsSync(terminalsDir(p.home)), false);
});
