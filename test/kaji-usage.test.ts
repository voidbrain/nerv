import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { Store } from '../src/store.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KajiLink, signedHeaders, type RegistryPort } from '../src/kaji-link.ts';
import { sanitizeHostUsage, type HostUsage } from '../src/host-usage.ts';

/** F-215-T02: usage over two Kaji links (invented hosts): heartbeat, on-demand ask, first-hand only, bounds. */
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
const root = unlockRootKey(createRootKey('a long test passphrase').file, 'a long test passphrase');
let serial = 0;
const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
const port = (reg: Registry, main: string): RegistryPort => ({
  bases: async () => reg.bases(),
  records: async () => reg.records(),
  add: async () => 0,
  seen: async (u) => reg.seen(u),
  lastSeen: async () => reg.lastSeen(),
  main: async () => main,
});
const sample = (cpu: number): HostUsage => ({
  at: new Date().toISOString(),
  cpu: { load: [cpu, 1, 1], cores: [cpu, 20] },
  gpu: { devicePercent: 5, rendererPercent: 4, tilerPercent: 3, inUseBytes: 1024 },
  memory: { totalBytes: 8 * 1024 ** 3, usedBytes: 4 * 1024 ** 3, pressure: { level: 'normal' }, swap: null },
  disks: [{ mount: '/', sizeBytes: 1000, freeBytes: 400, availableBytes: 300 }],
  reasons: {},
  note: 'invented host',
});

test('a usage sample keeps only well-formed, bounded fields', () => {
  const ok = sample(10);
  assert.deepEqual(sanitizeHostUsage(JSON.parse(JSON.stringify(ok))), ok);
  assert.equal(sanitizeHostUsage({ ...ok, cpu: { load: [1], cores: null } }), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, cpu: { load: [1, 1, 1], cores: Array(513).fill(1) } }), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, disks: Array(65).fill(ok.disks![0]) }), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, at: 'never' }), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, memory: { ...ok.memory, totalBytes: -1 } }), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, reasons: { gpu: 7 } }), undefined);
  assert.equal(sanitizeHostUsage('x'), undefined);
  assert.equal(sanitizeHostUsage({ ...ok, note: 'a\nb' })!.note, 'a b');
});

test('the main base hears a base usage in its heartbeat and asks on demand at most every 5 s while a panel is open', async () => {
  const A = keys(),
    B = keys();
  const pa = await freePort(),
    pb = await freePort();
  const sa = new Store(':memory:'),
    sb = new Store(':memory:');
  const ra = new Registry(sa.db, root.publicKey),
    rb = new Registry(sb.db, root.publicKey);
  for (const r of [
    rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Main', publicKey: A.publicKey, address: `127.0.0.1:${pa}` }),
    rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Side', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
  ]) {
    ra.add(r);
    rb.add(r);
  }
  const logs: string[] = [];
  let asked = 0;
  let sideSample: unknown = sample(11);
  const la = new KajiLink({
    baseId: 'NERV-01',
    key: A.privateKey,
    publicKey: A.publicKey,
    registry: port(ra, 'NERV-01'),
    log: (l) => logs.push(l),
    usage: async () => sample(99),
  });
  const lb = new KajiLink({
    baseId: 'NERV-02',
    key: B.privateKey,
    publicKey: B.publicKey,
    registry: port(rb, 'NERV-01'),
    log: () => {},
    usage: async () => {
      asked++;
      return sideSample as HostUsage;
    },
  });
  try {
    await la.start(60_000);
    await lb.start(60_000);
    await la.heartbeat();
    // Heartbeat: first-hand, under the sender's own ID; the main base's own sample never lands under a third base.
    assert.deepEqual(Object.keys(la.peerUsage()), ['NERV-02']);
    assert.equal(la.peerUsage()['NERV-02']!.usage.cpu.load[0], 11);
    await lb.heartbeat();
    assert.deepEqual(Object.keys(lb.peerUsage()), ['NERV-01']);
    assert.equal(lb.peerUsage()['NERV-01']!.usage.cpu.load[0], 99, 'the reply carries the main base usage too');

    // On demand: one ask per base per 5 s.
    const t = Date.now();
    const before = asked;
    la.requestUsage();
    for (let i = 0; i < 200 && asked === before; i++) await new Promise((d) => setTimeout(d, 25));
    assert.equal(asked, before + 1, 'opening a panel asks at once');
    await la.pollUsage(t + 100);
    const afterFirst = asked;
    sideSample = sample(22);
    await la.pollUsage(t + 1_000);
    assert.equal(asked, afterFirst, 'no second ask inside 5 s');
    await la.pollUsage(t + 6_000);
    assert.equal(asked, afterFirst + 1);
    assert.equal(la.peerUsage()['NERV-02']!.usage.cpu.load[0], 22);
    // No panel for 15 s: nothing is asked.
    await la.pollUsage(t + 40_000);
    assert.equal(asked, afterFirst + 1);

    // Only the main base may ask: the side base asking the main base is refused.
    const res = await fetch(`http://127.0.0.1:${pa}/kaji/usage`, {
      method: 'POST',
      body: '{}',
      headers: signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/usage', '{}'),
    });
    assert.equal(res.status, 403);

    // An invalid sample is dropped, logged once, and the last good one stays.
    // (A well-behaved base never sends one: its own check drops it first, so a raw signed heartbeat stands in.)
    const bad = JSON.stringify({ seen: {}, usage: { ...sample(33), cpu: { load: [1], cores: null } } });
    for (let i = 0; i < 2; i++) {
      const hb = await fetch(`http://127.0.0.1:${pa}/kaji/heartbeat`, {
        method: 'POST',
        body: bad,
        headers: signedHeaders('NERV-02', B.privateKey, 'req', 'POST', '/kaji/heartbeat', bad),
      });
      assert.equal(hb.status, 200);
    }
    assert.equal(la.peerUsage()['NERV-02']!.usage.cpu.load[0], 22);
    assert.equal(logs.filter((l) => /usage sample from NERV-02 was invalid/.test(l)).length, 1);

    // An unreachable base keeps its last sample, with the time it arrived.
    await lb.stop();
    await la.pollUsage(Date.now());
    assert.equal(la.peerUsage()['NERV-02']!.usage.cpu.load[0], 22);
    assert.ok(Number.isFinite(Date.parse(la.peerUsage()['NERV-02']!.receivedAt)));
  } finally {
    await la.stop();
    await lb.stop();
    sa.close();
    sb.close();
  }
});
