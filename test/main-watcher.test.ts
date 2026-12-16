// F-135-T02: the watcher of the watcher, across the join. Two bases on the Kaji line (the main and the other base),
// heartbeat tracking on the other base, and delivery into its durable inbox, from which every channel sends it once.
// The silence limit is shortened for the test; neutral invented base names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { Store } from '../src/store.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KajiLink, type RegistryPort } from '../src/kaji-link.ts';
import { MAIN_SILENCE_MS, MainWatcher, mainWatchQuiet } from '../src/main-watcher.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const p = (s.address() as { port: number }).port;
  await new Promise<void>((d) => s.close(() => d()));
  return p;
};
const keys = () => {
  const k = generateKeyPairSync('ed25519');
  return {
    privateKey: k.privateKey,
    publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};
const root = (() => {
  const f = createRootKey('a long test passphrase');
  return { ...unlockRootKey(f.file, 'a long test passphrase') };
})();
let serial = 0;
const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
const port = (reg: Registry): RegistryPort => ({
  bases: async () => reg.bases(),
  records: async () => reg.records(),
  add: async () => 0,
  seen: async (u) => reg.seen(u),
  lastSeen: async () => reg.lastSeen(),
  main: async () => reg.main(),
});
const LIMIT_MS = 400;

test('F-135-T02: the other base tells the owner once that the main is silent, once that it is back; a short restart sends nothing', async () => {
  const A = keys(),
    B = keys();
  const pa = await freePort(),
    pb = await freePort();
  const sa = new Store(':memory:'),
    sb = new Store(':memory:');
  const ra = new Registry(sa.db, root.publicKey),
    rb = new Registry(sb.db, root.publicKey);
  for (const r of [
    rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Alpha', publicKey: A.publicKey, address: `127.0.0.1:${pa}` }),
    rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Beta', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
    rec({ kind: 'main', baseId: 'NERV-01' }),
  ]) {
    ra.add(r);
    rb.add(r);
  }
  const main = new KajiLink({
    baseId: 'NERV-01',
    key: A.privateKey,
    publicKey: A.publicKey,
    registry: port(ra),
    log: () => {},
    watchMain: { limitMs: LIMIT_MS, notify: (message) => void sa.addBrief(message) },
  });
  const other = new KajiLink({
    baseId: 'NERV-02',
    key: B.privateKey,
    publicKey: B.publicKey,
    registry: port(rb),
    log: () => {},
    watchMain: { limitMs: LIMIT_MS, notify: (message) => void sb.addBrief(message) },
  });
  const notices = (s: Store) => s.inboxPage(0, 20).items.map((i) => i.message);
  try {
    await main.start(60_000);
    await other.heartbeat();
    assert.ok(rb.lastSeen()['NERV-01'], 'the other base hears the main');

    // A planned restart (an update) shorter than the limit: nothing reaches the owner.
    await main.stop();
    await other.heartbeat();
    await main.start(60_000);
    await other.heartbeat();
    assert.deepEqual(notices(sb), [], 'a restart inside the limit sends nothing');

    // The main goes silent past the limit: one notice naming the base and the last heartbeat, no repeat.
    await main.stop();
    await other.heartbeat();
    await wait(LIMIT_MS + 100);
    await other.heartbeat();
    await other.heartbeat();
    await other.heartbeat();
    const down = notices(sb);
    assert.equal(down.length, 1, 'one notice for the whole outage');
    assert.match(down[0]!, /The main base Alpha \(NERV-01\) has not answered since \d{2}:\d{2}/);
    // F-135-T07: module alerts go through the main base, so they stop with it.
    assert.match(down[0]!, /Grover and FPVBuddy alerts are not being delivered while it is silent\./);

    // It answers again: one recovery notice; the main itself never reports its own silence.
    await main.start(60_000);
    await other.heartbeat();
    await other.heartbeat();
    const all = notices(sb);
    assert.equal(all.length, 2, 'one recovery notice');
    assert.match(all[1]!, /The main base Alpha \(NERV-01\) answers again/);
    assert.deepEqual(notices(sa), [], 'the main base sends nothing about itself');
  } finally {
    await main.stop();
    await other.stop();
    sa.close();
    sb.close();
  }
});

test('F-135-T02: the notice in Italian names the day when the main was last heard on another day; minutes on return', async () => {
  const sent: string[] = [];
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => void sent.push(m),
    language: () => 'it',
    timeZone: () => 'Europe/Rome',
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const last = '2026-03-01T22:50:00.000Z';
  await w.beat(main, false, last, new Date('2026-03-01T23:04:00.000Z'));
  assert.deepEqual(sent, [], 'not before the limit (15 minutes)');
  await w.beat(main, false, last, new Date('2026-03-01T23:05:00.000Z'));
  await w.beat(main, false, last, new Date('2026-03-01T23:30:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^⚠️ La base principale Alpha \(NERV-01\) non risponde dalle 1 mar 23:50 \(15 minuti\)\./);
  assert.match(sent[0]!, /Gli avvisi di Grover e FPVBuddy non vengono consegnati finché tace\./);
  await w.beat(main, true, '2026-03-01T23:31:00.000Z', new Date('2026-03-01T23:31:00.000Z'));
  assert.equal(sent[1], '✅ La base principale Alpha (NERV-01) risponde di nuovo, dopo 41 minuti di silenzio.');
  await w.beat(main, true, '2026-03-01T23:32:00.000Z', new Date('2026-03-01T23:32:00.000Z'));
  assert.equal(sent.length, 2, 'nothing more while it answers');
});

// F-135-T06: owner 2026-12-09, "wait for a 07:00 summary". Between 23:00 and 07:00 local time the notice waits; at
// 07:00 one summary names a silence that already ended (with how long it lasted), or the main still silent.
test('F-135-T06: at night the notice waits for the 07:00 summary; a main back before 07:00 is still named', async () => {
  const sent: string[] = [];
  const timeZone = 'Europe/Rome';
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => void sent.push(m),
    timeZone: () => timeZone,
    quiet: (now) => mainWatchQuiet(now, timeZone),
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  // Silent from 01:10 to 02:40 local (CET is UTC+1): past the 15-minute limit, at night.
  const last = '2026-03-02T00:10:00.000Z';
  await w.beat(main, false, last, new Date('2026-03-02T00:30:00.000Z'));
  await w.beat(main, false, last, new Date('2026-03-02T01:00:00.000Z'));
  await w.beat(main, true, '2026-03-02T01:40:00.000Z', new Date('2026-03-02T01:40:00.000Z'));
  await w.beat(main, true, '2026-03-02T05:59:00.000Z', new Date('2026-03-02T05:59:00.000Z'));
  assert.deepEqual(sent, [], 'nothing during the night');
  await w.beat(main, true, '2026-03-02T06:00:00.000Z', new Date('2026-03-02T06:00:00.000Z'));
  assert.equal(sent.length, 1, 'one summary at 07:00');
  assert.match(sent[0]!, /Alpha \(NERV-01\) did not answer from 01:10 to 02:40 \(90 minutes\)/);
  await w.beat(main, true, '2026-03-02T06:01:00.000Z', new Date('2026-03-02T06:01:00.000Z'));
  assert.equal(sent.length, 1, 'the summary is sent once');

  // By day the notice still comes at once.
  await w.beat(main, false, '2026-03-02T08:00:00.000Z', new Date('2026-03-02T08:15:00.000Z'));
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /has not answered since 09:00/);
});

test('F-135-T06: a main still silent at 07:00 gets the usual notice then, in Italian, and its return later', async () => {
  const sent: string[] = [];
  const timeZone = 'Europe/Rome';
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => void sent.push(m),
    language: () => 'it',
    timeZone: () => timeZone,
    quiet: (now) => mainWatchQuiet(now, timeZone),
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const last = '2026-03-01T22:50:00.000Z'; // 23:50 local
  await w.beat(main, false, last, new Date('2026-03-01T23:30:00.000Z'));
  assert.deepEqual(sent, [], 'not at night');
  await w.beat(main, false, last, new Date('2026-03-02T06:00:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^⚠️ La base principale Alpha \(NERV-01\) non risponde dalle 1 mar 23:50/);
  await w.beat(main, true, '2026-03-02T06:10:00.000Z', new Date('2026-03-02T06:10:00.000Z'));
  assert.match(sent[1]!, /risponde di nuovo/);

  // A silence told in the evening that ends at night: the return waits for the summary too.
  sent.length = 0;
  await w.beat(main, false, '2026-03-02T21:00:00.000Z', new Date('2026-03-02T21:20:00.000Z'));
  assert.equal(sent.length, 1, 'told at 22:20');
  await w.beat(main, true, '2026-03-03T01:00:00.000Z', new Date('2026-03-03T01:00:00.000Z'));
  assert.equal(sent.length, 1, 'the return at 02:00 waits');
  await w.beat(main, true, '2026-03-03T06:00:00.000Z', new Date('2026-03-03T06:00:00.000Z'));
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /Alpha \(NERV-01\) non ha risposto dalle 2 mar 22:00 alle 02:00 \(240 minuti\)/);
});

test('F-135-T06: night is 23:00 to 07:00 in the owner time zone', () => {
  assert.equal(mainWatchQuiet(new Date('2026-03-02T21:59:00.000Z'), 'Europe/Rome'), false);
  assert.equal(mainWatchQuiet(new Date('2026-03-02T22:00:00.000Z'), 'Europe/Rome'), true);
  assert.equal(mainWatchQuiet(new Date('2026-03-03T05:59:00.000Z'), 'Europe/Rome'), true);
  assert.equal(mainWatchQuiet(new Date('2026-03-03T06:00:00.000Z'), 'Europe/Rome'), false);
});

test('F-135-T03: a main base whose reminder delivery hangs stops its heartbeat: the other base tells the owner, then that it is back', async () => {
  const A = keys(),
    B = keys();
  const pa = await freePort(),
    pb = await freePort();
  const sa = new Store(':memory:'),
    sb = new Store(':memory:');
  const ra = new Registry(sa.db, root.publicKey),
    rb = new Registry(sb.db, root.publicKey);
  for (const r of [
    rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Alpha', publicKey: A.publicKey, address: `127.0.0.1:${pa}` }),
    rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Beta', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
    rec({ kind: 'main', baseId: 'NERV-01' }),
  ]) {
    ra.add(r);
    rb.add(r);
  }
  // The part that delivers reminders (the scheduler in the nervous process) answers or not; the socket stays up.
  let delivering = true;
  const main = new KajiLink({
    baseId: 'NERV-01',
    key: A.privateKey,
    publicKey: A.publicKey,
    registry: port(ra),
    log: () => {},
    alive: async () => delivering,
  });
  const other = new KajiLink({
    baseId: 'NERV-02',
    key: B.privateKey,
    publicKey: B.publicKey,
    registry: port(rb),
    log: () => {},
    watchMain: { limitMs: LIMIT_MS, notify: (message) => void sb.addBrief(message) },
  });
  const notices = () => sb.inboxPage(0, 20).items.map((i) => i.message);
  try {
    await main.start(60_000);
    await other.heartbeat();
    assert.ok(rb.lastSeen()['NERV-01'], 'the other base hears the main while it delivers');

    // The scheduler hangs while the Kaji socket still answers: the main stops its heartbeat, sending and answering.
    delivering = false;
    await main.heartbeat();
    await other.heartbeat();
    await wait(LIMIT_MS + 100);
    await main.heartbeat();
    await other.heartbeat();
    await other.heartbeat();
    const down = notices();
    assert.equal(down.length, 1, 'one notice while the main hangs');
    assert.match(down[0]!, /The main base Alpha \(NERV-01\) has not answered since/);

    delivering = true;
    await main.heartbeat();
    await other.heartbeat();
    assert.equal(notices().length, 2);
    assert.match(notices()[1]!, /answers again/);
  } finally {
    await main.stop();
    await other.stop();
    sa.close();
    sb.close();
  }
});
