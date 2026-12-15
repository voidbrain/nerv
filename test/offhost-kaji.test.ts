import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { KajiLink, type RegistryPort } from '../src/kaji-link.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import {
  copyDates,
  copyName,
  createBackupKey,
  decryptBackup,
  encryptBackup,
  receivedDir,
  storeReceived,
  validateBackup,
  type BackupConfig,
} from '../src/offhost.ts';
import { snapshotDates, snapshotDir, startSnapshots } from '../src/snapshots.ts';
import { Store } from '../src/store.ts';

const PASS = 'correct horse battery';
const backupKey = createBackupKey(PASS);
const root = (() => {
  const f = createRootKey('a long test passphrase');
  return unlockRootKey(f.file, 'a long test passphrase');
})();
let serial = 0;
const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
  signRecord(root.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
const keys = () => {
  const k = generateKeyPairSync('ed25519');
  return {
    privateKey: k.privateKey,
    publicKey: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
};
const freePort = async () => {
  const s = createServer();
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const p = (s.address() as { port: number }).port;
  await new Promise<void>((d) => s.close(() => d()));
  return p;
};
const port = (reg: Registry): RegistryPort => ({
  bases: async () => reg.bases(),
  records: async () => reg.records(),
  add: async () => 0,
  seen: async (u) => reg.seen(u),
  lastSeen: async () => reg.lastSeen(),
});
const until = async (done: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !done();) {
    if (Date.now() > end) throw Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** Two enrolled bases on loopback: the Mac (NERV-01) and Tabgha (NERV-02), each with its own data home. `start` names the
 * links started here. `taken` runs between reserving Tabgha's port and starting the links: a reproduction hands that port
 * to another listener, as another test process can (B-414). A reserved port is free only until it is released: when a
 * started link could not listen on its own, the bases are set up again on fresh ports. */
async function bases(
  tabghaBackup: () => BackupConfig | undefined,
  start: 'both' | 'mac' = 'both',
  taken?: (tabghaPort: number) => Promise<unknown>,
) {
  for (let attempt = 1; ; attempt++) {
    const b = await basesOnce(tabghaBackup, start, taken);
    if (b.listening) return b;
    await b.done();
    if (attempt === 5) throw new Error('the test bases could not listen on loopback ports');
  }
}

async function basesOnce(
  tabghaBackup: () => BackupConfig | undefined,
  start: 'both' | 'mac',
  taken?: (tabghaPort: number) => Promise<unknown>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-kaji-backup-')),
    mac = join(dir, 'mac'),
    tabgha = join(dir, 'tabgha');
  mkdirSync(mac);
  mkdirSync(tabgha);
  const A = keys(),
    B = keys(),
    pa = await freePort(),
    pb = await freePort();
  const sa = new Store(':memory:'),
    sb = new Store(':memory:'),
    ra = new Registry(sa.db, root.publicKey),
    rb = new Registry(sb.db, root.publicKey);
  for (const r of [
    rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Neo Tokyo-3', publicKey: A.publicKey, address: `127.0.0.1:${pa}` }),
    rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
  ]) {
    ra.add(r);
    rb.add(r);
  }
  const heard: string[] = [];
  const la = new KajiLink({
    baseId: 'NERV-01',
    key: A.privateKey,
    publicKey: A.publicKey,
    registry: port(ra),
    log: (l) => heard.push(`NERV-01 ${l}`),
  });
  const lb = new KajiLink({
    baseId: 'NERV-02',
    key: B.privateKey,
    publicKey: B.publicKey,
    registry: port(rb),
    log: (l) => heard.push(`NERV-02 ${l}`),
    onBackup: async (from, date, copy) => storeReceived(tabgha, tabghaBackup(), from, date, copy),
  });
  const database = join(mac, 'nerv.sqlite'),
    db = new DatabaseSync(database);
  db.exec(
    "CREATE TABLE reminders (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO reminders (title) VALUES ('Water the plants')",
  );
  await taken?.(pb);
  await la.start(60_000);
  if (start === 'both') await lb.start(60_000);
  const listens = (base: string) => heard.some((l) => l.startsWith(`${base} Kaji: listening on `));
  return {
    listening: listens('NERV-01') && (start === 'mac' || listens('NERV-02')),
    mac,
    tabgha,
    database,
    la,
    lb,
    done: async () => {
      await la.stop();
      await lb.stop();
      db.close();
      sa.close();
      sb.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const macConfig: BackupConfig = { publicKey: backupKey.publicKey, copies: [], peers: ['NERV-02'] };

test('the nightly copy reaches Tabgha over the Kaji line encrypted, and only the owner key restores it', async () => {
  const b = await bases(() => ({ copies: [], accept: ['NERV-01'] }));
  try {
    const lines: string[] = [];
    const stop = startSnapshots(
      b.mac,
      () => b.database,
      () => 'UTC',
      (l) => lines.push(l),
      5,
      () => macConfig,
      (peer, date, copy) => b.la.sendBackup(peer, date, copy),
      () => new Date('2030-01-15T12:00:00Z'),
    );
    const received = receivedDir(b.tabgha, 'NERV-01');
    await until(() => copyDates(received).length > 0);
    await stop();
    assert.deepEqual(lines, []);
    const [date] = snapshotDates(snapshotDir(b.mac));
    assert.deepEqual(copyDates(received), [date]);
    const stored = readFileSync(join(received, copyName(date!)));
    assert.ok(!stored.includes(Buffer.from('Water the plants')));

    const restored = join(b.mac, 'restored.sqlite');
    writeFileSync(restored, decryptBackup(stored, backupKey.privatePem, PASS));
    const db = new DatabaseSync(restored, { readOnly: true });
    assert.deepEqual(
      db
        .prepare('SELECT title FROM reminders')
        .all()
        .map((r) => r.title),
      ['Water the plants'],
    );
    db.close();
  } finally {
    await b.done();
  }
});

/** The refusal flow: Tabgha accepts no copies; the Mac's nightly loop sends one and logs the answer once. */
async function refusal(b: Awaited<ReturnType<typeof bases>>) {
  const lines: string[] = [];
  let sends = 0;
  const stop = startSnapshots(
    b.mac,
    () => b.database,
    () => 'UTC',
    (l) => lines.push(l),
    5,
    () => macConfig,
    (peer, date, copy) => (sends++, b.la.sendBackup(peer, date, copy)),
    () => new Date('2030-01-15T12:00:00Z'),
  );
  await until(() => lines.length > 0);
  await new Promise((r) => setTimeout(r, 100));
  await stop();
  assert.equal(sends, 1);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^Copy for \d{4}-\d{2}-\d{2} to NERV-02 was refused \(403\); next attempt tomorrow\.$/);
  assert.equal(copyDates(receivedDir(b.tabgha, 'NERV-01')).length, 0);
}

test('a base that does not accept copies refuses them; the sender logs it once and does not ask again that night', async () => {
  const b = await bases(() => undefined);
  try {
    await refusal(b);
  } finally {
    await b.done();
  }
});

test('B-414: Tabgha port taken by another listener before it starts: the test bases still meet, so a 403 reads as refused', async () => {
  let squatter: Server | undefined;
  const b = await bases(
    () => undefined,
    'both',
    async (tabghaPort) => {
      if (squatter) return;
      // Another test process listening on the port just released: it accepts and drops, as a foreign server would.
      squatter = createServer((socket) => socket.destroy());
      await new Promise<void>((d) => squatter!.listen(tabghaPort, '127.0.0.1', d));
    },
  );
  try {
    await refusal(b);
  } finally {
    await b.done();
    await new Promise<void>((d) => (squatter ? squatter.close(() => d()) : d()));
  }
});

test('an unreachable peer is reported as waiting, once, and is not retried every minute', async () => {
  const b = await bases(() => ({ copies: [], accept: ['NERV-01'] }), 'mac'); // Tabgha's link is not started: nothing listens on its address
  try {
    await assert.rejects(b.la.sendBackup('NERV-02', '2030-01-15', Buffer.from('x')), { code: 'EUNREACHABLE' });
    await assert.rejects(b.la.sendBackup('NERV-09', '2030-01-15', Buffer.from('x')), { code: 'EREFUSED' });
    const lines: string[] = [];
    let sends = 0;
    const stop = startSnapshots(
      b.mac,
      () => b.database,
      () => 'UTC',
      (l) => lines.push(l),
      5,
      () => macConfig,
      (peer, date, copy) => (sends++, b.la.sendBackup(peer, date, copy)),
      () => new Date('2030-01-15T12:00:00Z'),
    );
    await until(() => lines.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    await stop();
    assert.equal(sends, 1);
    assert.match(lines[0]!, /to NERV-02 waits: the base cannot be reached over the Kaji line/);
  } finally {
    await b.done();
  }
});

test('a receiver stores only copies from bases it accepts, only shaped like a copy, and keeps the newest', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-received-'));
  try {
    const config = validateBackup({ accept: ['NERV-01'], keep: 2 }, home);
    const copy = encryptBackup(Buffer.from('x'), backupKey.publicKey);
    assert.equal(storeReceived(home, config, 'NERV-03', '2030-01-15', copy), 'refused');
    assert.equal(storeReceived(home, config, 'NERV-01', '2030-01-15', Buffer.from('not a copy')), 'refused');
    assert.equal(storeReceived(home, config, 'NERV-01', '../../x', copy), 'refused');
    for (const d of ['2030-01-13', '2030-01-14', '2030-01-15'])
      assert.equal(storeReceived(home, config, 'NERV-01', d, copy), 'stored');
    assert.deepEqual(copyDates(receivedDir(home, 'NERV-01')), ['2030-01-15', '2030-01-14']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('config: a receiver needs no backup key; a sender to peers needs one', () => {
  assert.deepEqual(validateBackup({ accept: ['NERV-01'] }, '/data/nerv'), { copies: [], accept: ['NERV-01'] });
  for (const bad of [
    { peers: ['NERV-02'] },
    { accept: ['nerv-01'] },
    { accept: ['NERV-01', 'NERV-01'] },
    { accept: ['NERV-01'], publicKey: backupKey.publicKey },
    {},
  ])
    assert.throws(() => validateBackup(bad, '/data/nerv'), /Invalid backup/);
});
