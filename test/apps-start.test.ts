// F-265-T04: Start, Stop and the lock of a registered app, by docs/decisions/app-contract.md. launchd is a fake that
// keeps what was loaded; no test talks to the real one. The stand-in app is test/fixtures/stand-in-app.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  chmodSync,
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
import type { AppRow } from '../src/app-row.ts';
import { appsApi } from '../src/apps-api.ts';
import { AppRunner } from '../src/apps-launchd.ts';
import { takeLock } from '../src/apps-lock.ts';
import { inspectApp, readApps, writeApps, type AppsPlace } from '../src/apps.ts';
import type { Probes } from '../src/apps-state.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { installStandIn, standInNode } from './fixtures/stand-in-app/install.ts';

const posix = { skip: process.platform === 'win32' ? 'POSIX file owners and modes' : false };
const PID = 777;
const BORN = 'Tue Dec 22 10:00:00 2026';

interface Mac {
  place: AppsPlace;
  agent: string;
  probes: Probes;
  runner: AppRunner;
  /** launchctl calls that change something, in order. */
  changes: string[][];
  loaded: { path: string; pid?: number } | null;
  /** What a bootstrap does. */
  onStart: 'runs' | 'crashes' | 'silent' | 'refused';
  /** Seconds a bootout takes; Infinity: it never ends. */
  stopTakes: number;
  busy: boolean;
  /** Its health does not answer. */
  mute: boolean;
  stranger: boolean;
  /** Start times by process number, as ps tells them. */
  processes: Map<number, string>;
  seconds: () => number;
  log: () => string[];
}
/** A Mac with the stand-in registered; its clock moves only when NERV waits. */
function mac(t: TestContext, runs: 'on-demand' | 'always' = 'on-demand'): Mac {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-apps-start-')));
  chmodSync(userHome, 0o755);
  t.after(() => rmSync(userHome, { recursive: true, force: true }));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  const place: AppsPlace = { userHome, home, installs: [], uid: process.getuid?.() ?? 0, launchdFolders: [] };
  const agent = installStandIn(userHome, { runs });
  const { app, current, fingerprint } = inspectApp(place, 'standin');
  writeApps(home, new Map([['standin', { kind: 'mac', id: 'standin', app, current, fingerprint }]]));
  let clock = Date.parse('2026-12-22T15:00:00Z');
  const began = clock;
  let gone = Infinity;
  const m = {
    place,
    agent,
    changes: [],
    loaded: null,
    onStart: 'runs',
    stopTakes: 1,
    busy: false,
    mute: false,
    stranger: false,
    processes: new Map([[process.pid, BORN]]),
    seconds: () => (clock - began) / 1000,
    log: () =>
      existsSync(join(home, 'service.log')) ? readFileSync(join(home, 'service.log'), 'utf8').trim().split('\n') : [],
  } as unknown as Mac;
  const listens = () => m.loaded?.pid !== undefined && m.onStart === 'runs';
  m.probes = {
    now: () => clock,
    connects: async () => listens() || m.stranger,
    health: async () =>
      m.mute ? null : { app: 'standin', version: '1.2.0', lastUse: '2026-12-22T14:59:00Z', busy: m.busy },
    run: async (program, args, env) => {
      if (clock >= gone) {
        m.loaded = null;
        gone = Infinity;
      }
      if (program === '/bin/ps') {
        assert.equal(env?.TZ, 'UTC', 'ps prints local time: a journey must not change what it says');
        const born = m.processes.get(Number(args.at(-1)));
        return { status: born ? 0 : 1, out: born ? `${born}\n` : '' };
      }
      if (program === '/usr/bin/git') return { status: 128, out: '' };
      if (program === '/usr/sbin/lsof')
        return {
          status: 0,
          out:
            (listens() ? `p${PID}\ncnode\nf9\nn127.0.0.1:4390\n` : '') +
            (m.stranger ? 'p5\ncpython\nf9\nn127.0.0.1:4390\n' : ''),
        };
      assert.equal(program, '/bin/launchctl');
      const [verb, target, file] = args;
      const label = `gui/${place.uid}/com.voidbrain.standin`;
      if (verb === 'print') {
        assert.equal(target, label);
        if (!m.loaded) return { status: 113, out: '' };
        const argv = [standInNode(userHome), join(userHome, '.standin/app/server.mjs')]
          .map((a) => `\t\t${a}\n`)
          .join('');
        const pid = m.loaded.pid ? `\tpid = ${m.loaded.pid}\n` : '';
        return { status: 0, out: `x = {\n\tpath = ${m.loaded.path}\n\targuments = {\n${argv}\t}\n${pid}}\n` };
      }
      m.changes.push(args);
      if (verb === 'bootstrap') {
        assert.deepEqual([target, file, args.length], [`gui/${place.uid}`, agent, 3]);
        if (m.onStart === 'refused') return { status: 5, out: '' };
        m.loaded = { path: agent, ...(m.onStart === 'crashes' ? {} : { pid: PID }) };
      } else {
        assert.deepEqual([verb, target, args.length], ['bootout', label, 2]);
        gone = clock + m.stopTakes * 1000;
      }
      return { status: 0, out: '' };
    },
  };
  m.runner = new AppRunner(place, m.probes, async (ms) => {
    clock += ms;
    await new Promise((done) => setImmediate(done));
  });
  return m;
}

test('F-265-T04: Start loads the registered file, answers at once and says when the app runs', posix, async (t) => {
  const m = mac(t);
  const first = await m.runner.start('standin');
  assert.equal(first.status, 202);
  assert.deepEqual(m.changes, [['bootstrap', `gui/${m.place.uid}`, m.agent]]);
  await m.runner.settled();
  assert.match(m.log()[0]!, /^apps: standin started by a tap: running, 2026-/);
  assert.equal(m.log().length, 1);
  assert.equal((await m.runner.start('standin')).status, 200, 'a second tap finds it running');
  assert.equal(m.changes.length, 1);
});

test('F-265-T04: two taps at once start it once', posix, async (t) => {
  const m = mac(t);
  const both = await Promise.all([m.runner.start('standin'), m.runner.start('standin')]);
  assert.deepEqual(both.map((a) => a.status).sort(), [202, 409]);
  assert.equal(m.changes.length, 1);
  await m.runner.settled();
});

test('F-265-T04: while it starts it can be stopped, and is not started twice', posix, async (t) => {
  const m = mac(t);
  m.onStart = 'silent';
  const answer = await m.runner.start('standin');
  assert.equal(answer.row?.state, 'starting');
  assert.deepEqual(answer.row?.buttons, ['stop']);
  assert.equal((await m.runner.start('standin')).status, 200);
  assert.equal(m.changes.length, 1);
  const stopped = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(stopped.row?.state, 'off');
  assert.equal(stopped.row?.didNotStart, undefined, 'the owner stopped it: it did not fail');
  await m.runner.settled();
  assert.ok(!m.log().some((l) => l.includes('did not start')));
});

test('F-265-T04: an app that does not answer in 60 seconds did not start, with its log named', posix, async (t) => {
  for (const [how, state] of [
    ['silent', 'not-answering'],
    ['crashes', 'off'],
  ] as const) {
    const m = mac(t);
    m.onStart = how;
    await m.runner.start('standin');
    await m.runner.settled();
    assert.ok(m.seconds() >= 60 && m.seconds() < 65);
    const row = await m.runner.row('standin');
    assert.equal(row?.state, state);
    assert.equal(row?.didNotStart, true);
    assert.equal(row?.log, join(m.place.userHome, '.standin/logs/app.log'));
    assert.match(m.log()[0]!, /did not start/);
    assert.equal(m.changes.length, 1, 'NERV leaves the process for the owner to stop');
    // After a crash the label is still loaded: the next start boots it out first.
    m.onStart = 'runs';
    if (how === 'silent') continue;
    await m.runner.start('standin');
    assert.deepEqual(
      m.changes.map((c) => c[0]),
      ['bootstrap', 'bootout', 'bootstrap'],
    );
    await m.runner.settled();
    assert.equal((await m.runner.row('standin'))?.didNotStart, undefined);
  }
});

test(
  'F-265-T04: nothing starts on a used port, from a changed file, for a stranger’s id or a website',
  posix,
  async (t) => {
    const m = mac(t);
    m.stranger = true;
    const used = await m.runner.start('standin');
    assert.equal(used.status, 409);
    assert.equal(used.row?.usedBy, 'python');
    m.stranger = false;
    installStandIn(m.place.userHome, { app: { name: 'Another' } });
    assert.equal((await m.runner.start('standin')).row?.state, 'changed');
    installStandIn(m.place.userHome);
    assert.equal((await m.runner.start('clay')).status, 404);
    const apps = readApps(m.place.home);
    apps.set('maps', { kind: 'site', id: 'maps', name: 'Maps', address: 'https://example.org/' });
    writeApps(m.place.home, apps);
    assert.equal((await m.runner.start('maps')).status, 404);
    assert.equal((await m.runner.stop('maps', { by: 'tap' })).status, 404);
    assert.deepEqual(m.changes, []);
    m.onStart = 'refused';
    assert.equal((await m.runner.start('standin')).status, 502);
    assert.match(m.log().at(-1)!, /launchd did not load it/);
  },
);

test('F-265-T04: Stop says Off only when launchd let go and the port is quiet', posix, async (t) => {
  const m = mac(t);
  await m.runner.start('standin');
  await m.runner.settled();
  m.stopTakes = 12;
  const from = m.seconds();
  const off = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(off.status, 200);
  assert.equal(off.row?.state, 'off');
  assert.ok(m.seconds() - from >= 12);
  assert.match(m.log().at(-1)!, /^apps: standin stopped by a tap/);
  const again = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(again.status, 200, 'already off');
  assert.equal(m.changes.filter((c) => c[0] === 'bootout').length, 1);

  await m.runner.start('standin');
  await m.runner.settled();
  m.stopTakes = Infinity;
  const stuck = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(stuck.status, 502);
  assert.equal(stuck.row?.state, 'running');
  assert.match(m.log().at(-1)!, /did not stop/);
});

test('F-265-T04: a stranger on the port is named after Stop, and never ended', posix, async (t) => {
  const m = mac(t);
  await m.runner.start('standin');
  await m.runner.settled();
  m.stranger = true;
  // Two programs on the port: whose health would answer is unknown, so NERV asks first.
  assert.equal((await m.runner.stop('standin', { by: 'tap' })).status, 409);
  const answer = await m.runner.stop('standin', { by: 'tap', anyway: true });
  assert.equal(answer.status, 200);
  assert.equal(answer.row?.state, 'port-used');
  assert.equal(answer.row?.usedBy, 'python');
  assert.ok(m.seconds() < 30, 'it does not wait for the other program');
});

test('F-265-T04: a busy app is stopped only after a second yes', posix, async (t) => {
  const m = mac(t);
  await m.runner.start('standin');
  await m.runner.settled();
  m.busy = true;
  const asked = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(asked.status, 409);
  assert.equal(asked.row?.busy, true);
  installStandIn(m.place.userHome, { app: { name: 'Another' } });
  assert.equal((await m.runner.stop('standin', { by: 'tap' })).status, 409, 'also when it is Changed');
  assert.ok(m.loaded);
  assert.equal((await m.runner.stop('standin', { by: 'tap', anyway: true })).status, 200);
  assert.equal(m.loaded, null);
});

test('F-265-T04: when NERV cannot ask whether something is unsaved, Stop needs the second yes', posix, async (t) => {
  const m = mac(t);
  await m.runner.start('standin');
  await m.runner.settled();
  m.mute = true;
  const silent = await m.runner.stop('standin', { by: 'tap' });
  assert.equal(silent.status, 409);
  assert.equal(silent.row?.busy, null);
  assert.match(silent.error ?? '', /cannot tell/);
  m.mute = false;
  // A launchd file that fails its checks: NERV does not know what to ask.
  installStandIn(m.place.userHome, { keys: { Label: '<string>com.voidbrain.x</string>' } });
  const changed = await m.runner.stop('standin', { by: 'tap' });
  assert.deepEqual([changed.status, changed.row?.state, changed.row?.busy], [409, 'changed', null]);
  assert.ok(m.loaded);
  assert.equal((await m.runner.stop('standin', { by: 'tap', anyway: true })).status, 200);
});

test('F-265-T04: Start never ends a process that appeared after the look', posix, async (t) => {
  const m = mac(t);
  let looks = 0;
  const { run } = m.probes;
  m.probes.run = (program, args, env) => {
    if (program === '/bin/launchctl' && args[0] === 'print' && ++looks === 2) m.loaded = { path: m.agent, pid: PID };
    return run(program, args, env);
  };
  const answer = await m.runner.start('standin');
  assert.equal(answer.status, 200);
  assert.equal(answer.row?.state, 'running');
  assert.deepEqual(m.changes, []);
});

test('F-265-T04: a Stop that fails while the app starts does not end the watch', posix, async (t) => {
  const m = mac(t);
  m.onStart = 'silent';
  m.stopTakes = Infinity;
  await m.runner.start('standin');
  assert.equal((await m.runner.stop('standin', { by: 'tap' })).status, 502);
  await m.runner.settled();
  assert.ok(m.log().some((l) => l.includes('did not start')));
  assert.ok(!m.log().some((l) => l.includes('stopped before')));
});

test('F-265-T04: a lock that cannot be read refuses, and never hangs NERV', posix, async (t) => {
  const m = mac(t);
  mkdirSync(join(m.place.home, 'app-locks/standin.json'), { recursive: true });
  await assert.rejects(takeLock(m.place.home, 'standin', 'start', m.probes), /cannot read the lock/);
  await assert.rejects(m.runner.start('standin'), /cannot read the lock/);
  assert.deepEqual(m.changes, []);
});

test(
  'F-265-T04: a lock that becomes unreadable during a start or stop is logged, and its answer stands',
  posix,
  async (t) => {
    const m = mac(t);
    const lock = join(m.place.home, 'app-locks/standin.json');
    const { run } = m.probes;
    m.probes.run = (program, args, env) => {
      if (args[0] === 'bootstrap' || args[0] === 'bootout') {
        rmSync(lock);
        mkdirSync(lock);
      }
      return run(program, args, env);
    };
    assert.equal((await m.runner.start('standin')).status, 202);
    await m.runner.settled();
    assert.ok(m.log().some((l) => l.includes('cannot read the lock')));
    rmSync(lock, { recursive: true });
    assert.equal((await m.runner.stop('standin', { by: 'tap' })).status, 200);
  },
);

test(
  'F-265-T04: a Stop that ended a starting app ends its watch, also when another program took the port',
  posix,
  async (t) => {
    const m = mac(t);
    m.onStart = 'silent';
    await m.runner.start('standin');
    const { run } = m.probes;
    m.probes.run = (program, args, env) => {
      if (args[0] === 'bootout') m.stranger = true;
      return run(program, args, env);
    };
    const answer = await m.runner.stop('standin', { by: 'tap' });
    assert.deepEqual([answer.status, answer.row?.state], [200, 'port-used']);
    await m.runner.settled();
    assert.ok(m.log().some((l) => l.includes('stopped before it answered')));
    assert.ok(!m.log().some((l) => l.includes('did not start')));
  },
);

test('F-265-T04: one lock per app; a left-over one is cleared, a live one never', posix, async (t) => {
  const m = mac(t);
  const lock = await takeLock(m.place.home, 'standin', 'update', m.probes);
  assert.ok(typeof lock !== 'string');
  assert.equal(await takeLock(m.place.home, 'standin', 'start', m.probes), 'update');
  const other = await takeLock(m.place.home, 'clay', 'start', m.probes);
  assert.ok(typeof other !== 'string', 'another app has its own');
  const held = await m.runner.start('standin');
  assert.equal(held.status, 409);
  assert.match(held.error ?? '', /update/);
  assert.deepEqual(m.changes, []);
  lock.release();
  other.release();
  assert.deepEqual(readdirSync(join(m.place.home, 'app-locks')), []);

  const file = join(m.place.home, 'app-locks/standin.json');
  const left = (pid: number, started: string) =>
    writeFileSync(file, JSON.stringify({ operation: 'stop', pid, started, token: 'x' }));
  left(4242, BORN);
  const afterCrash = await takeLock(m.place.home, 'standin', 'start', m.probes);
  assert.ok(typeof afterCrash !== 'string', 'no such process');
  // The lock now belongs to someone else: releasing an old one leaves it.
  left(4242, BORN);
  afterCrash.release();
  assert.ok(existsSync(file));
  m.processes.set(4242, 'Wed Dec 23 09:00:00 2026');
  const afterRestart = await takeLock(m.place.home, 'standin', 'start', m.probes);
  assert.ok(typeof afterRestart !== 'string', 'another program has the number');
  afterRestart.release();
  m.processes.set(4242, BORN);
  left(4242, BORN);
  assert.equal(await takeLock(m.place.home, 'standin', 'start', m.probes), 'stop');
  writeFileSync(file, '{');
  assert.ok(typeof (await takeLock(m.place.home, 'standin', 'start', m.probes)) !== 'string', 'half a lock is no lock');
});

test('F-265-T04: many takers of a left-over lock: one gets it', posix, async (t) => {
  const m = mac(t);
  mkdirSync(join(m.place.home, 'app-locks'));
  writeFileSync(
    join(m.place.home, 'app-locks/standin.json'),
    JSON.stringify({ operation: 'stop', pid: 4242, started: BORN, token: 'x' }),
  );
  const all = await Promise.all(Array.from({ length: 8 }, () => takeLock(m.place.home, 'standin', 'start', m.probes)));
  assert.equal(all.filter((l) => typeof l !== 'string').length, 1);
});

test('F-265-T04: the routes take an id from the signed-in owner and nothing else', posix, async (t) => {
  const m = mac(t);
  const token = 'a'.repeat(32);
  const store = new Store(':memory:');
  const server = makeServer(store, token, { apps: appsApi(m.runner, 'darwin') }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.close();
  });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/apps`;
  const post = (path: string, body?: string, headers: Record<string, string> = { Authorization: `Bearer ${token}` }) =>
    fetch(at + path, { method: 'POST', headers, ...(body === undefined ? {} : { body }) });
  assert.equal((await post('/standin/start', undefined, {})).status, 401);
  for (const [path, body] of [
    ['/standin/start', '{"file":"/x"}'],
    ['/standin/start', '{"anyway":true}'],
    ['/standin/stop', '{"anyway":1}'],
    ['/standin/stop', '{"anyway":true,"label":"x"}'],
    ['/standin/stop', '[]'],
    ['/standin/stop', 'x'],
    ['/standin/start?x=1', undefined],
  ] as const)
    assert.equal((await post(path, body)).status, 400, `${path} ${body}`);
  for (const path of ['/../start', '/standin/restart', '/a%2Fb/start', '/clay/start'])
    assert.equal((await post(path)).status, 404, path);
  assert.equal((await fetch(at + '/standin/start', { headers: { Authorization: `Bearer ${token}` } })).status, 405);
  assert.deepEqual(m.changes, []);

  const started = await post('/standin/start');
  assert.equal(started.status, 202);
  assert.equal(((await started.json()) as { app: AppRow }).app.id, 'standin');
  await m.runner.settled();
  m.busy = true;
  const busy = await post('/standin/stop', '{}');
  assert.equal(busy.status, 409);
  assert.equal(((await busy.json()) as { app: AppRow }).app.busy, true);
  assert.equal((await post('/standin/stop', '{"anyway":true}')).status, 200);
  assert.equal(m.loaded, null);

  const linux = appsApi(m.runner, 'linux');
  const url = new URL('http://x/api/apps/standin/start');
  assert.equal((await linux({ method: 'POST' } as never, url)).status, 409);
});
