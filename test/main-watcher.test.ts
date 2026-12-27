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
import { MAIN_SILENCE_MS, MainWatcher } from '../src/main-watcher.ts';
import { RpcFault } from '../src/rpc.ts';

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

// F-249-T03: the owner on 2026-12-23, asked what may come at night: yes to "a warning that NERV itself is down". It
// replaces the 07:00 summary of F-135-T06 (2026-12-09).
test('F-249-T03: a main base silent at night is told at once, as urgent; its return is an outcome', async () => {
  const sent: [string, string][] = [];
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m, level) => void sent.push([m, level]),
    timeZone: () => 'Europe/Rome',
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const last = '2026-03-02T00:10:00.000Z'; // 01:10 local
  await w.beat(main, false, last, new Date('2026-03-02T00:30:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]![0], /has not answered since 01:10/);
  assert.equal(sent[0]![1], 'urgent');
  await w.beat(main, true, '2026-03-02T01:40:00.000Z', new Date('2026-03-02T01:40:00.000Z'));
  assert.equal(sent[1]![1], 'info');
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

test('F-135-T08: after a late warning (-32001), a returning main base tells "answers again" once', async () => {
  const sent: [string, string][] = [];
  let fail: Error | undefined = new RpcFault(-32001, 'nervous inbox.notice timed out.');
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m, level) => {
      if (fail) {
        const err = fail;
        fail = undefined;
        throw err;
      }
      sent.push([m, level]);
    },
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const last = '2026-03-02T10:00:00.000Z';
  await assert.rejects(
    () => w.beat(main, false, last, new Date('2026-03-02T10:15:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32001,
  );
  assert.equal(sent.length, 0);
  await w.beat(main, true, '2026-03-02T10:18:00.000Z', new Date('2026-03-02T10:18:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]![0], /The main base Alpha \(NERV-01\) answers again, after 18 minutes of silence\./);
  assert.equal(sent[0]![1], 'info');
  await w.beat(main, true, '2026-03-02T10:19:00.000Z', new Date('2026-03-02T10:19:00.000Z'));
  assert.equal(sent.length, 1, 'answers again is told once');
});

test('F-135-T08: after a late warning (-32001), a silent main base tells the warning again', async () => {
  const sent: [string, string][] = [];
  const failures: (Error | undefined)[] = [
    new RpcFault(-32001, 'nervous inbox.notice timed out after 5000 ms; outcome may be unknown.'),
    new RpcFault(-32004, 'Process queue is full.'),
  ];
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m, level) => {
      const err = failures.shift();
      if (err) throw err;
      sent.push([m, level]);
    },
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const last = '2026-03-02T10:00:00.000Z';
  await assert.rejects(
    () => w.beat(main, false, last, new Date('2026-03-02T10:15:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32001,
  );
  await assert.rejects(
    () => w.beat(main, false, last, new Date('2026-03-02T10:16:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32004,
  );
  assert.equal(sent.length, 0);
  await w.beat(main, false, last, new Date('2026-03-02T10:17:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]![0], /The main base Alpha \(NERV-01\) has not answered since/);
  assert.equal(sent[0]![1], 'urgent');
  await w.beat(main, false, last, new Date('2026-03-02T10:18:00.000Z'));
  assert.equal(sent.length, 1, 'no repeat once delivered');
  await w.beat(main, true, '2026-03-02T10:19:00.000Z', new Date('2026-03-02T10:19:00.000Z'));
  assert.equal(sent.length, 2);
  assert.match(sent[1]![0], /answers again, after 19 minutes of silence\./);

  // A refusal on a retry does not erase an earlier late warning if the main base then answers.
  const second: string[] = [];
  const nextFailures: (Error | undefined)[] = [
    new RpcFault(-32001, 'timed out'),
    new RpcFault(-32004, 'Process queue is full.'),
  ];
  const w2 = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => {
      const err = nextFailures.shift();
      if (err) throw err;
      second.push(m);
    },
  });
  await assert.rejects(
    () => w2.beat(main, false, last, new Date('2026-03-02T10:15:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32001,
  );
  await assert.rejects(
    () => w2.beat(main, false, last, new Date('2026-03-02T10:16:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32004,
  );
  assert.equal(second.length, 0);
  await w2.beat(main, true, '2026-03-02T10:17:00.000Z', new Date('2026-03-02T10:17:00.000Z'));
  assert.equal(second.length, 1);
  assert.match(second[0]!, /answers again, after 17 minutes of silence\./);
});

test('F-135-T08: a refused warning is told again while silent, and its return says nothing', async () => {
  const sent: [string, string][] = [];
  const failures: (Error | undefined)[] = [
    new RpcFault(-32004, 'Process queue is full.'),
    new Error('refused'),
    new RpcFault(-32004, 'Process queue is full.'),
  ];
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m, level) => {
      const err = failures.shift();
      if (err) throw err;
      sent.push([m, level]);
    },
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };

  await assert.rejects(
    () => w.beat(main, false, '2026-03-02T10:00:00.000Z', new Date('2026-03-02T10:15:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32004,
  );
  await w.beat(main, true, '2026-03-02T10:16:00.000Z', new Date('2026-03-02T10:16:00.000Z'));
  assert.equal(sent.length, 0, 'return after a queue refusal says nothing');

  await assert.rejects(
    () => w.beat(main, false, '2026-03-02T11:00:00.000Z', new Date('2026-03-02T11:15:00.000Z')),
    /refused/,
  );
  await w.beat(main, true, '2026-03-02T11:16:00.000Z', new Date('2026-03-02T11:16:00.000Z'));
  assert.equal(sent.length, 0, 'return after another error says nothing');

  const last = '2026-03-02T12:00:00.000Z';
  await assert.rejects(
    () => w.beat(main, false, last, new Date('2026-03-02T12:15:00.000Z')),
    (e: unknown) => e instanceof RpcFault && e.code === -32004,
  );
  assert.equal(sent.length, 0);
  await w.beat(main, false, last, new Date('2026-03-02T12:16:00.000Z'));
  assert.equal(sent.length, 1);
  assert.match(sent[0]![0], /The main base Alpha \(NERV-01\) has not answered since/);
  assert.equal(sent[0]![1], 'urgent');
  await w.beat(main, true, '2026-03-02T12:17:00.000Z', new Date('2026-03-02T12:17:00.000Z'));
  assert.equal(sent.length, 2);
  assert.match(sent[1]![0], /answers again, after 17 minutes of silence\./);
});
