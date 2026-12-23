// F-265-T06: an on-demand app stops after a while without use (docs/decisions/app-contract.md, "Idle stop").
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runApps } from '../src/apps-cli.ts';
import { IdleWatch } from '../src/apps-idle.ts';
import { takeLock } from '../src/apps-lock.ts';
import { APPS_FILE, readApps, writeApps, type MacApp } from '../src/apps.ts';
import { PID, mac, posix } from './fixtures/fake-mac.ts';
import { installStandIn } from './fixtures/stand-in-app/install.ts';

/** The stand-in runs, was used at 14:59, and NERV has looked once at 15:00. */
async function running(t: TestContext, idleMinutes?: number | null, runs: 'on-demand' | 'always' = 'on-demand') {
  const m = mac(t, runs);
  const entry = readApps(m.place.home).get('standin') as MacApp;
  writeApps(m.place.home, new Map([['standin', { ...entry, ...(idleMinutes === undefined ? {} : { idleMinutes }) }]]));
  m.loaded = { path: m.agent, pid: PID };
  const watch = new IdleWatch(m.runner);
  await watch.check();
  /** Minutes pass, with NERV's look at the end of each. */
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      m.pass(1);
      await watch.check();
    }
  };
  return { m, watch, minutes, stopped: () => m.changes.some((c) => c[0] === 'bootout') };
}

test('F-265-T06: an app without use stops after 30 minutes, not before, and the log says why', posix, async (t) => {
  const { m, minutes, stopped } = await running(t);
  await minutes(28);
  assert.equal(stopped(), false, '29 minutes');
  await minutes(1);
  assert.equal(stopped(), true);
  assert.equal(m.loaded, null);
  assert.match(m.log().at(-1)!, /^apps: standin stopped after its time without use: off/);
});

test("F-265-T06: the owner's own time counts, and none means never", posix, async (t) => {
  const short = await running(t, 5);
  await short.minutes(4);
  assert.equal(short.stopped(), true);
  const never = await running(t, null);
  await never.minutes(120);
  assert.equal(never.stopped(), false);
  const always = await running(t, undefined, 'always');
  await always.minutes(120);
  assert.equal(always.stopped(), false);
});

test('F-265-T06: use, something unsaved, no answer or a time to come leave it running', posix, async (t) => {
  for (const change of [
    { lastUse: '2026-12-22T15:20:00Z' },
    { busy: true },
    { mute: true },
    { lastUse: '2026-12-23T15:00:00Z' },
  ]) {
    const { m, minutes, stopped } = await running(t);
    Object.assign(m, change);
    await minutes(45);
    assert.equal(stopped(), false, JSON.stringify(change));
  }
});

test('F-265-T06: only an app that launchd runs is stopped, never another program on its port', posix, async (t) => {
  const { m, minutes } = await running(t);
  m.loaded = null;
  m.stranger = true;
  await minutes(45);
  assert.deepEqual(m.changes, []);
  m.loaded = { path: m.agent, pid: PID }; // both at once: whose health answered is unknown
  await minutes(2);
  assert.deepEqual(m.changes, []);
});

test('F-265-T06: a visible page keeps its app at the shortest time, also when a ping is lost', posix, async (t) => {
  const { m, watch, stopped } = await running(t, 3);
  for (let minute = 1; minute <= 30; minute++) {
    if (minute % 5) m.lastUse = new Date(m.probes.now() + 1_000).toISOString(); // its page reports once a minute
    m.pass(1);
    await watch.check();
    assert.equal(stopped(), false, `minute ${minute}`);
  }
});

test('F-265-T06: apps.json with a time under the shortest one is not read', posix, (t) => {
  const m = mac(t);
  const entry = readApps(m.place.home).get('standin') as MacApp;
  for (const idleMinutes of [0, 1, 2, 1441, 3.5]) {
    writeApps(m.place.home, new Map([['standin', { ...entry, idleMinutes }]]));
    assert.throws(() => readApps(m.place.home), /cannot read apps\.json/, String(idleMinutes));
  }
  writeApps(m.place.home, new Map([['standin', { ...entry, idleMinutes: 3 }]]));
  assert.equal(readApps(m.place.home).size, 1);
});

test('F-265-T06: a clock set back counts as a sleep', posix, async (t) => {
  const { m, watch, stopped } = await running(t);
  m.lastUse = '2026-12-22T10:00:00Z';
  m.pass(-120);
  await watch.check();
  assert.equal(stopped(), false);
  m.pass(1);
  await watch.check();
  assert.equal(stopped(), true);
});

test('F-265-T06: an app that changed since it was registered is not stopped by itself', posix, async (t) => {
  const { m, minutes, stopped } = await running(t);
  installStandIn(m.place.userHome, { app: { name: 'Another' } });
  await minutes(45);
  assert.equal(stopped(), false, 'it answers, but its state is Changed, not Running');
});

test('F-265-T06: a lock that cannot be read is logged once, and again after it was sound', posix, async (t) => {
  const { m, minutes } = await running(t);
  const lock = join(m.place.home, 'app-locks/standin.json');
  const lines = () => m.log().filter((l) => l.includes('cannot read the lock')).length;
  mkdirSync(lock, { recursive: true });
  await minutes(40);
  assert.equal(lines(), 1);
  m.lastUse = new Date(m.probes.now()).toISOString(); // used again: the trouble is over
  await minutes(2);
  await minutes(40);
  assert.equal(lines(), 2);
});

test('F-265-T06: an app that never stops is logged once, not every minute', posix, async (t) => {
  const { m, minutes } = await running(t);
  m.stopTakes = Infinity;
  await minutes(60);
  assert.ok(m.changes.length > 1, 'it tries again');
  assert.equal(m.log().filter((l) => l.includes('did not stop after its time without use')).length, 1);
  m.stopTakes = 1;
  await minutes(3);
  assert.equal(m.loaded, null);
  assert.match(m.log().at(-1)!, /stopped after its time without use: off/);
});

test('F-265-T06: under the lock it asks again: a use at the last moment keeps the app', posix, async (t) => {
  const { m, minutes, stopped } = await running(t);
  await minutes(28);
  const { health } = m.probes;
  let asked = 0;
  m.probes.health = async (port, id) => {
    if (++asked === 2) m.lastUse = '2026-12-22T15:29:00Z';
    return health(port, id);
  };
  await minutes(1);
  assert.equal(asked, 2);
  assert.equal(stopped(), false);
});

test('F-265-T06: after a sleep the first look stops nothing, so a visible page can report first', posix, async (t) => {
  const { m, watch, stopped } = await running(t);
  m.pass(8 * 60);
  await watch.check();
  assert.equal(stopped(), false);
  m.lastUse = new Date(m.probes.now()).toISOString();
  m.pass(1);
  await watch.check();
  assert.equal(stopped(), false, 'its page was open');
  m.pass(8 * 60);
  await watch.check();
  m.pass(1);
  await watch.check();
  assert.equal(stopped(), true, 'no page reported');
});

test('F-265-T06: a sleep between the look and the stop stops nothing', posix, async (t) => {
  const { m, minutes, stopped } = await running(t);
  await minutes(28);
  const { health } = m.probes;
  let asked = 0;
  m.probes.health = async (port, id) => {
    if (++asked === 1) {
      const answer = await health(port, id);
      m.pass(8 * 60);
      return answer;
    }
    return health(port, id);
  };
  await minutes(1);
  assert.equal(stopped(), false);
});

test('F-265-T06: a NERV that has just started looks first, and stops at the next look', posix, async (t) => {
  const { m, stopped } = await running(t);
  m.pass(60);
  const restarted = new IdleWatch(m.runner);
  await restarted.check();
  assert.equal(stopped(), false);
  m.pass(1);
  await restarted.check();
  assert.equal(stopped(), true, 'the last use comes from the app');
});

test('F-265-T06: a held lock is skipped until the next minute; a broken register stops nothing', posix, async (t) => {
  const { m, minutes, stopped } = await running(t);
  await minutes(28);
  const lock = await takeLock(m.place.home, 'standin', 'update', m.probes);
  assert.ok(typeof lock === 'object');
  await minutes(3);
  assert.equal(stopped(), false);
  lock.release();
  const register = join(m.place.home, APPS_FILE);
  const entries = readApps(m.place.home);
  writeFileSync(register, '{');
  await minutes(2);
  assert.equal(stopped(), false);
  writeApps(m.place.home, entries);
  await minutes(1);
  assert.equal(stopped(), true);
});

test('F-265-T06: nerv apps idle keeps the time in apps.json and says what it means', posix, async (t) => {
  const m = mac(t);
  const lines: string[] = [];
  const idle = (...args: string[]) =>
    runApps(['idle', ...args], {
      interactive: false,
      platform: 'darwin',
      print: (line) => lines.push(line),
      ask: async () => '',
      place: m.place,
      nervPorts: () => [],
      probes: m.probes,
    });
  const kept = () => (readApps(m.place.home).get('standin') as MacApp).idleMinutes;
  await idle('standin', '45');
  assert.equal(kept(), 45);
  assert.match(lines.at(-1)!, /stops after 45 minutes without use/);
  assert.match(m.log().at(-1)!, /^apps: standin stops after 45 minutes without use, set in a terminal/);
  await idle('standin', '3');
  assert.equal(kept(), 3);
  await idle('standin', 'always');
  assert.equal(kept(), null);
  assert.match(lines.at(-1)!, /stays on/);
  for (const wrong of ['0', '1', '2', '1441', '-5', '1.5', '05', 'never', ''])
    await assert.rejects(idle('standin', wrong), /3 to 1440/, wrong);
  await assert.rejects(idle('standin'), /Usage/);
  await assert.rejects(idle('nobody', '5'), /No app nobody/);
  assert.equal(kept(), null);
});

test('F-265-T06: an always-on app takes no time: launchd would start it again', posix, async (t) => {
  const m = mac(t, 'always');
  const io = {
    interactive: false,
    platform: 'darwin' as const,
    print: () => {},
    ask: async () => '',
    nervPorts: () => [],
  };
  await assert.rejects(runApps(['idle', 'standin', '30'], { ...io, place: m.place, probes: m.probes }), /always on/);
});

test('F-265-T06: the service looks once a minute until it closes', posix, (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const m = mac(t);
  const watch = new IdleWatch(m.runner);
  let looks = 0;
  watch.check = async () => void looks++;
  const end = watch.start();
  t.mock.timers.tick(120_000);
  assert.equal(looks, 2);
  end();
  t.mock.timers.tick(120_000);
  assert.equal(looks, 2);
});
