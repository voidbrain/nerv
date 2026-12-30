/**
 * F-110-T05: common settings over the Kaji line, the contract in docs/design/F-110-T05-common-settings.md, item 12.
 * Two (or three) linked bases run in this process: the main base signs a common change, the others check it every time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KajiLink, type RegistryPort } from '../src/kaji-link.ts';
import {
  CommonSettings,
  CommonSettingsRefused,
  commonSettingsPort,
  commonSettingsService,
  signCommonSettings,
  type CommonSettingsBody,
  type CommonTrust,
} from '../src/common-settings.ts';
import { SETTINGS_IN_FORCE_FILE, readConfig, writeSettingsInForce } from '../src/config.ts';
import { NativeAuth, initializeNativeTLS } from '../src/native-auth.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';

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
  add: async (rs) => {
    let n = 0;
    for (const r of rs) {
      try {
        if (reg.add(r) === 'added') n++;
      } catch {
        /* dropped */
      }
    }
    return n;
  },
  seen: async (u) => reg.seen(u),
  lastSeen: async () => reg.lastSeen(),
});
const trustOf = (reg: Registry): CommonTrust => ({ root: root.publicKey, bases: reg.bases(), records: reg.records() });
const refused = (status: number, code: RegExp) => (e: unknown) =>
  e instanceof CommonSettingsRefused && e.status === status && code.test(e.code);

interface Base {
  id: string;
  k: { privateKey: KeyObject; publicKey: string };
  reg: Registry;
  common: CommonSettings;
  link: KajiLink;
  logs: string[];
}

/** NERV-01 (main at epoch 1), NERV-02 and NERV-03, all enrolled and linked; B keeps its settings in a file. */
async function three(t: { after(fn: () => unknown): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-common-'));
  const ids = ['NERV-01', 'NERV-02', 'NERV-03'];
  const ks = ids.map(() => keys());
  const ports = await Promise.all(ids.map(() => freePort()));
  const enrol = ids.map((id, i) =>
    rec({ kind: 'enrol', baseId: id, name: id, publicKey: ks[i]!.publicKey, address: `127.0.0.1:${ports[i]}` }),
  );
  const main = rec({ kind: 'main', baseId: 'NERV-01', coordinatorEpoch: 1 });
  const stores: Store[] = [];
  const dbs: DatabaseSync[] = [];
  const bases: Base[] = ids.map((id, i) => {
    const store = new Store(':memory:');
    stores.push(store);
    const reg = new Registry(store.db, root.publicKey);
    for (const r of [...enrol, main]) reg.add(r);
    const db = new DatabaseSync(i === 1 ? join(dir, 'b.db') : ':memory:');
    dbs.push(db);
    const logs: string[] = [];
    const common = new CommonSettings(db, (l) => logs.push(l));
    const link = new KajiLink({
      baseId: id,
      key: ks[i]!.privateKey,
      publicKey: ks[i]!.publicKey,
      registry: port(reg),
      log: (l) => logs.push(l),
      settings: commonSettingsPort(common, async () => trustOf(reg)),
    });
    return { id, k: ks[i]!, reg, common, link, logs };
  });
  for (const b of bases) await b.link.start(60_000);
  t.after(async () => {
    for (const b of bases) await b.link.stop();
    for (const db of dbs) if (db.isOpen) db.close();
    for (const s of stores) s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { A: bases[0]!, B: bases[1]!, C: bases[2]!, dir };
}
const signer = (b: Base) => ({ baseId: b.id, privateKey: b.k.privateKey, publicKey: b.k.publicKey });
/** A record built by hand, as a base that is not main (or an attacker holding a base key) could build one. */
const forge = (b: Base, over: Partial<CommonSettingsBody> = {}) =>
  signCommonSettings(b.k.privateKey, {
    v: 1,
    kind: 'common-settings',
    root: root.publicKey,
    issuer: b.id,
    issuerKey: b.k.publicKey,
    coordinatorEpoch: 1,
    seq: 1,
    issued: new Date().toISOString(),
    values: { 'brief.at': '06:00' },
    ...over,
  } as CommonSettingsBody);

test('F-110-T05 (a): a change on the main base reaches the other base, signed, and is logged there', async (t) => {
  const { A, B } = await three(t);
  const record = A.common.issue({ 'brief.at': '07:30' }, signer(A), trustOf(A.reg));
  assert.equal(await A.link.pushSettings(record), 2);
  assert.equal(B.common.inForce(B.reg.bases())['brief.at']?.value, '07:30');
  assert.equal(B.common.inForce(B.reg.bases())['brief.at']?.from, 'common');
  assert.equal(B.common.inForce(B.reg.bases())['brief.at']?.issuer, 'NERV-01');
  assert.deepEqual(B.common.record(), record, 'the record and its signature are stored as sent');
  assert.ok(B.logs.some((l) => /common settings: applied seq 1 from NERV-01/i.test(l)));
});

test('F-110-T05 (b): an override wins on its own base only, and the main base never sends it as common', async (t) => {
  const { A, B, C } = await three(t);
  B.common.setOverride('timeZone', 'Europe/London');
  await A.link.pushSettings(A.common.issue({ timeZone: 'Europe/Rome' }, signer(A), trustOf(A.reg)));
  assert.deepEqual(B.common.overlay(), { timeZone: 'Europe/London' });
  assert.equal(B.common.inForce(B.reg.bases()).timeZone?.from, 'base');
  assert.deepEqual(C.common.overlay(), { timeZone: 'Europe/Rome' });
  A.common.setOverride('channelFreshSeconds', 120);
  const next = A.common.issue({ 'brief.at': '09:00' }, signer(A), trustOf(A.reg));
  assert.deepEqual(next.body.values, { timeZone: 'Europe/Rome', 'brief.at': '09:00' }, 'no override travels');
  assert.equal(A.common.overlay().channelFreshSeconds, 120);
});

test('F-110-T05 (c): an unsigned record, a bad signature and one signed by a linked base that is not main are refused', async (t) => {
  const { A, B, C } = await three(t);
  const good = A.common.issue({ 'brief.at': '07:30' }, signer(A), trustOf(A.reg));
  const trust = trustOf(B.reg);
  assert.throws(() => B.common.receive({ body: good.body }, trust), refused(400, /malformed/));
  assert.throws(
    () =>
      B.common.receive({ body: { ...good.body, values: { 'brief.at': '05:00' } }, signature: good.signature }, trust),
    refused(403, /bad_signature/),
  );
  assert.throws(() => B.common.receive(forge(C), trust), refused(403, /not_main/));
  assert.throws(
    () => B.common.receive(forge(C, { issuer: 'NERV-01' }), trust),
    refused(403, /issuer_key/),
    "a key that is not the issuer's enrolled key",
  );
  // Over the line: a non-main sender is refused before its record is read; the main base's own push is not.
  assert.equal(await C.link.pushSettings(forge(C)), 0);
  // The main base's own genuine record, pushed by a base that is not main, is refused for its sender alone.
  assert.equal(await C.link.pushSettings(good), 0);
  assert.ok(
    B.logs.some((l) => /common settings from NERV-03 refused \(not_main: NERV-03 is not the main base/.test(l)),
  );
  assert.equal(B.common.record(), undefined);
  assert.throws(() => C.common.issue({ 'brief.at': '05:00' }, signer(C), trustOf(C.reg)), refused(403, /not_main/));
});

test('F-110-T05 (d): an older seq, or the same seq with other values, is refused, also after a restart', async (t) => {
  const { A, B, dir } = await three(t);
  const one = A.common.issue({ 'brief.at': '07:30' }, signer(A), trustOf(A.reg));
  const two = A.common.issue({ 'brief.at': '08:30' }, signer(A), trustOf(A.reg));
  assert.equal(B.common.receive(two, trustOf(B.reg)), 'applied');
  assert.equal(B.common.receive(two, trustOf(B.reg)), 'known');
  assert.throws(() => B.common.receive(one, trustOf(B.reg)), refused(409, /stale_settings/));
  const twin = forge(A, { seq: 2, values: { 'brief.at': '04:00' } });
  assert.throws(() => B.common.receive(twin, trustOf(B.reg)), refused(409, /stale_settings/));
  // A restart: a new connection on the same file keeps the order; nothing lives only in memory.
  const file = new DatabaseSync(join(dir, 'b.db'));
  try {
    const reopened = new CommonSettings(file);
    assert.throws(() => reopened.receive(one, trustOf(B.reg)), refused(409, /stale_settings/));
    assert.deepEqual(reopened.head(), { epoch: 1, seq: 2 });
    assert.equal(reopened.overlay()['brief.at'], '08:30');
  } finally {
    // Windows cannot remove the test folder while this connection holds b.db open.
    file.close();
  }
});

test("F-110-T05 (e): after a relocation the old main's record is refused and the new main's seq 1 wins", async (t) => {
  const { A, B, C } = await three(t);
  for (let i = 0; i < 5; i++) A.common.issue({ 'brief.at': `0${i}:00` }, signer(A), trustOf(A.reg));
  const old = A.common.issue({ 'brief.at': '07:00' }, signer(A), trustOf(A.reg));
  assert.equal(B.common.receive(old, trustOf(B.reg)), 'applied');
  const relocate = rec({ kind: 'main', baseId: 'NERV-03', coordinatorEpoch: 2 });
  for (const b of [A, B, C]) b.reg.add(relocate);
  assert.throws(() => B.common.receive(forge(A, { seq: 99 }), trustOf(B.reg)), refused(403, /not_main|epoch/));
  const first = C.common.issue({ timeZone: 'Asia/Tokyo' }, signer(C), trustOf(C.reg));
  assert.deepEqual([first.body.coordinatorEpoch, first.body.seq], [2, 1]);
  assert.equal(B.common.receive(first, trustOf(B.reg)), 'applied');
  assert.deepEqual(B.common.head(), { epoch: 2, seq: 1 });
});

test("F-110-T05 (f): a revoked issuer's queued record is refused; its earlier values stay, marked", async (t) => {
  const { A, B } = await three(t);
  const one = A.common.issue({ 'brief.at': '07:30' }, signer(A), trustOf(A.reg));
  const queued = A.common.issue({ 'brief.at': '05:30' }, signer(A), trustOf(A.reg));
  assert.equal(B.common.receive(one, trustOf(B.reg)), 'applied');
  B.reg.add(rec({ kind: 'revoke', baseId: 'NERV-01', publicKey: A.k.publicKey }));
  assert.throws(() => B.common.receive(queued, trustOf(B.reg)), refused(403, /not_main|issuer/));
  const brief = B.common.inForce(B.reg.bases())['brief.at'];
  assert.equal(brief?.value, '07:30', 'nothing is rolled back');
  assert.equal(brief?.revokedIssuer, true, 'marked as from a revoked base');
});

test('F-110-T05 (g, h): a key outside the allow-list or an invalid value refuses the whole record', async (t) => {
  const { A, B } = await three(t);
  for (const values of [
    { 'brief.at': '07:30', 'updatePolicy.enabled': true },
    { 'brief.at': '07:30', syncThreshold: 50 },
    { 'brief.at': '07:30', token: 'x'.repeat(30) },
  ])
    assert.throws(
      () => B.common.receive(forge(A, { values: values as never }), trustOf(B.reg)),
      refused(400, /not_allowed/),
    );
  for (const values of [
    { channelFreshSeconds: 5 },
    { 'brief.at': '25:00' },
    { timeZone: 'Not/AZone' },
    { 'updatePolicy.schedule': { mode: 'apply', checkHour: 20, applyHour: 10, quietFrom: 8, quietUntil: 23 } },
  ])
    assert.throws(
      () => B.common.receive(forge(A, { values: values as never }), trustOf(B.reg)),
      refused(400, /invalid_value/),
    );
  assert.equal(B.common.record(), undefined, 'nothing of a refused record is applied');
  assert.throws(
    () => A.common.issue({ syncThreshold: 50 } as never, signer(A), trustOf(A.reg)),
    refused(400, /not_allowed/),
  );
  assert.throws(() => B.common.setOverride('updatePolicy.enabled' as never, true), refused(400, /not_allowed/));
});

test('F-110-T05: with a legacy main (epoch 0) common settings stay off', () => {
  const store = new Store(':memory:');
  try {
    const reg = new Registry(store.db, root.publicKey);
    const k = keys();
    reg.add(rec({ kind: 'enrol', baseId: 'NERV-09', name: 'old', publicKey: k.publicKey, address: '127.0.0.1:9' }));
    reg.add(rec({ kind: 'main', baseId: 'NERV-09' }));
    const common = new CommonSettings(new DatabaseSync(':memory:'));
    assert.throws(
      () => common.issue({ 'brief.at': '07:30' }, { baseId: 'NERV-09', ...k }, trustOf(reg)),
      refused(403, /epoch/),
    );
  } finally {
    store.close();
  }
});

test('F-110-T05 (i): a base that missed the push catches up by pulling after a heartbeat', async (t) => {
  const { A, B } = await three(t);
  const record = A.common.issue({ 'brief.at': '07:30' }, signer(A), trustOf(A.reg));
  assert.equal(B.common.record(), undefined, 'never pushed');
  await B.link.heartbeat();
  assert.deepEqual(B.common.record(), record);
  assert.ok(B.logs.some((l) => /common settings: applied seq 1 from NERV-01/i.test(l)));
});

test('F-110-T05: every change writes the values in force, and any process reading config there gets them', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-common-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const common = new CommonSettings(new DatabaseSync(':memory:'), undefined, (o) => writeSettingsInForce(home, o));
  common.setOverride('timeZone', 'Europe/London');
  common.setOverride('brief.at', 'off');
  common.setOverride('updatePolicy.schedule', {
    mode: 'notify',
    checkHour: 21,
    applyHour: 4,
    quietFrom: 8,
    quietUntil: 23,
  });
  const cfg = readConfig(home);
  assert.equal(cfg.timeZone, 'Europe/London');
  assert.equal(cfg.brief, undefined);
  assert.equal(cfg.updatePolicy?.schedule?.mode, 'notify');
  assert.equal(cfg.updatePolicy?.enabled, false, 'the on/off switch stays this base’s own');
});

test(
  'F-110-T05 join: on a linked base the dashboard routes write overrides, the main base edits common values, both read live',
  { timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-common-api-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', base: { id: 'NERV-01', name: 'Test' } }),
    );
    const store = new Store(':memory:');
    const reg = new Registry(store.db, root.publicKey);
    const k = keys();
    reg.add(rec({ kind: 'enrol', baseId: 'NERV-01', name: 'one', publicKey: k.publicKey, address: '127.0.0.1:9' }));
    reg.add(rec({ kind: 'main', baseId: 'NERV-01', coordinatorEpoch: 1 }));
    const common = new CommonSettings(new DatabaseSync(':memory:'), undefined, (o) => writeSettingsInForce(home, o));
    const pushed: unknown[] = [];
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    runtime.useCommonSettings(
      commonSettingsService({
        store: common,
        trust: async () => trustOf(reg),
        signer: { baseId: 'NERV-01', ...k },
        push: async (r) => (pushed.push(r), 0),
      }),
    );
    const token = 's'.repeat(32);
    const server = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    t.after(async () => {
      await new Promise((d) => {
        server.close(d);
        server.closeAllConnections();
      });
      await runtime.close();
      store.close();
      rmSync(home, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const call = (method: string, path: string, body?: unknown) =>
      fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await runtime.ready();
    // An unchanged form pins nothing; a changed field becomes this base's override, not a config.json edit.
    assert.equal((await call('PUT', '/api/settings/schedule', { timeZone: 'Asia/Tokyo', brief: 'off' })).status, 200);
    assert.deepEqual(Object.keys(common.inForce(reg.bases())), ['timeZone']);
    assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).timeZone, 'Europe/Rome');
    assert.equal(runtime.scheduleSettings().timeZone, 'Asia/Tokyo');
    // The main base's common edit: signed, pushed, and in force here except where this base overrides it.
    const changed = await call('PUT', '/api/settings/common', {
      values: { timeZone: 'Europe/Paris', 'brief.at': '07:15' },
    });
    assert.equal(changed.status, 200);
    assert.deepEqual(await changed.json(), { ok: true, seq: 1, took: 0 });
    assert.equal(pushed.length, 1);
    assert.deepEqual(runtime.scheduleSettings(), { brief: '07:15', timeZone: 'Asia/Tokyo', channelFreshSeconds: 90 });
    const view = (await (await call('GET', '/api/settings/common')).json()) as {
      main: boolean;
      settings: Record<string, { from: string; seq?: number }>;
    };
    assert.equal(view.main, true);
    assert.deepEqual(view.settings['brief.at'], { value: '07:15', from: 'common', issuer: 'NERV-01', seq: 1 });
    assert.equal(view.settings.timeZone?.from, 'base');
    const refusedEdit = await call('PUT', '/api/settings/common', { values: { syncThreshold: 50 } });
    assert.equal(refusedEdit.status, 400);
    assert.equal(((await refusedEdit.json()) as { code: string }).code, 'not_allowed');
    // The update schedule saved from this base's Settings is its override; the switch stays in config.json.
    const schedule = { mode: 'notify', checkHour: 21, applyHour: 4, quietFrom: 8, quietUntil: 23 };
    runtime.overrideUpdateSchedule(schedule as never);
    assert.equal(common.inForce(reg.bases())['updatePolicy.schedule']?.from, 'base');
    assert.deepEqual(readConfig(home).updatePolicy?.schedule, schedule);
  },
);

test('F-110-T05: a malformed or foreign settings-in-force file stops config reads, like a bad config.json', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-common-file-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, SETTINGS_IN_FORCE_FILE), JSON.stringify({ syncThreshold: 10 }));
  assert.throws(() => readConfig(home), /not a common setting/);
  writeFileSync(join(home, SETTINGS_IN_FORCE_FILE), JSON.stringify({ channelFreshSeconds: 5 }));
  assert.throws(() => readConfig(home), /Telegram freshness/);
});

test('F-110-T09: clearOverride restores the common value and later updates; unknown keys are refused', async (t) => {
  const { A, B } = await three(t);
  await A.link.pushSettings(A.common.issue({ timeZone: 'Europe/Paris' }, signer(A), trustOf(A.reg)));
  B.common.setOverride('timeZone', 'Asia/Tokyo');
  assert.equal(B.common.overlay().timeZone, 'Asia/Tokyo');
  assert.equal(B.common.inForce(B.reg.bases()).timeZone?.from, 'base');
  for (const bad of ['syncThreshold', 'updatePolicy.enabled', 'token', ''])
    assert.throws(() => B.common.clearOverride(bad), refused(400, /not_allowed/));
  assert.equal(B.common.clearOverride('timeZone'), true);
  assert.equal(B.common.overlay().timeZone, 'Europe/Paris');
  assert.deepEqual(B.common.inForce(B.reg.bases()).timeZone, {
    value: 'Europe/Paris',
    from: 'common',
    issuer: 'NERV-01',
    seq: 1,
  });
  assert.equal(B.common.clearOverride('timeZone'), false, 'clearing a setting with no override is a no-op');
  await A.link.pushSettings(A.common.issue({ timeZone: 'Europe/Berlin' }, signer(A), trustOf(A.reg)));
  assert.equal(B.common.overlay().timeZone, 'Europe/Berlin');
});

test(
  'F-110-T09 join: DELETE /api/settings/common/overrides/:key clears one override, refuses unknown keys and read-only sign-ins, and answers with the value in force',
  { timeout: 30000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-common-clear-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', base: { id: 'NERV-01', name: 'Test' } }),
    );
    const store = new Store(':memory:');
    const reg = new Registry(store.db, root.publicKey);
    const k = keys();
    reg.add(rec({ kind: 'enrol', baseId: 'NERV-01', name: 'one', publicKey: k.publicKey, address: '127.0.0.1:9' }));
    reg.add(rec({ kind: 'main', baseId: 'NERV-01', coordinatorEpoch: 1 }));
    const common = new CommonSettings(new DatabaseSync(':memory:'), undefined, (o) => writeSettingsInForce(home, o));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    runtime.useCommonSettings(
      commonSettingsService({
        store: common,
        trust: async () => trustOf(reg),
        signer: { baseId: 'NERV-01', ...k },
        push: async () => 0,
      }),
    );
    const token = 's'.repeat(32);
    const server = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
    const tls = initializeNativeTLS(home);
    const auth = new NativeAuth(home);
    const native = makeServer(runtime, token, {
      tls,
      native: { auth, fingerprint: tls.fingerprint, port: 4319, webPort: 4317 },
    });
    await Promise.all([
      new Promise<void>((d) => server.listen(0, '127.0.0.1', d)),
      new Promise<void>((d) => native.listen(0, '127.0.0.1', d)),
    ]);
    t.after(async () => {
      await Promise.all([
        new Promise((d) => {
          server.close(d);
          server.closeAllConnections();
        }),
        new Promise((d) => {
          native.close(d);
          native.closeAllConnections();
        }),
      ]);
      auth.close();
      await runtime.close();
      store.close();
      rmSync(home, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const nativePort = (native.address() as { port: number }).port;
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const call = (method: string, path: string, body?: unknown, authHeader = true) =>
      fetch(base + path, {
        method,
        headers: authHeader ? headers : { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const readOnlyToken = auth.claim(auth.issue('Mac').ticket).token;
    const callNative = (method: string, path: string, bearer: string) =>
      new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        const req = httpsRequest(
          {
            hostname: '127.0.0.1',
            port: nativePort,
            path,
            method,
            ca: tls.cert,
            headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
          },
          (res) => {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(data) as unknown }));
          },
        );
        req.on('error', reject);
        req.end();
      });
    await runtime.ready();
    const commonSchedule = { mode: 'apply', checkHour: 20, applyHour: 3, quietFrom: 8, quietUntil: 23 };
    const ownSchedule = { mode: 'notify', checkHour: 21, applyHour: 4, quietFrom: 8, quietUntil: 23 };
    assert.equal(
      (
        await call('PUT', '/api/settings/common', {
          values: { timeZone: 'Europe/Paris', 'updatePolicy.schedule': commonSchedule },
        })
      ).status,
      200,
    );
    assert.equal(
      (await call('PUT', '/api/settings/schedule', { timeZone: 'Asia/Tokyo', channelFreshSeconds: 180 })).status,
      200,
    );
    runtime.overrideUpdateSchedule(ownSchedule as never);
    assert.equal(runtime.scheduleSettings().timeZone, 'Asia/Tokyo');
    // Unauthenticated and read-only sign-ins are refused and leave the override in place.
    assert.equal((await call('DELETE', '/api/settings/common/overrides/timeZone', undefined, false)).status, 401);
    assert.equal((await callNative('DELETE', '/api/settings/common/overrides/timeZone', readOnlyToken)).status, 403);
    assert.equal(runtime.scheduleSettings().timeZone, 'Asia/Tokyo');
    // Unknown keys and queries are refused.
    for (const bad of ['syncThreshold', 'updatePolicy.enabled', '']) {
      const res = await call('DELETE', '/api/settings/common/overrides/' + bad);
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'not_allowed');
    }
    assert.equal((await call('DELETE', '/api/settings/common/overrides/timeZone?x=1')).status, 400);
    // Clearing timeZone restores the common value and returns it as the value in force.
    const clearedZone = await call('DELETE', '/api/settings/common/overrides/timeZone');
    assert.equal(clearedZone.status, 200);
    assert.deepEqual(await clearedZone.json(), {
      ok: true,
      key: 'timeZone',
      cleared: true,
      value: 'Europe/Paris',
      from: 'common',
      issuer: 'NERV-01',
      seq: 1,
    });
    assert.equal(runtime.scheduleSettings().timeZone, 'Europe/Paris');
    assert.equal(readConfig(home).timeZone, 'Europe/Paris');
    // Clearing a key with no common value restores the local config/default value.
    const clearedFresh = await call('DELETE', '/api/settings/common/overrides/channelFreshSeconds');
    assert.equal(clearedFresh.status, 200);
    assert.deepEqual(await clearedFresh.json(), {
      ok: true,
      key: 'channelFreshSeconds',
      cleared: true,
      value: 90,
      from: 'default',
    });
    assert.equal(runtime.scheduleSettings().channelFreshSeconds, 90);
    // Clearing a dotted key (updatePolicy.schedule) restores the common schedule.
    const clearedSched = await call('DELETE', '/api/settings/common/overrides/updatePolicy.schedule');
    assert.equal(clearedSched.status, 200);
    assert.deepEqual(await clearedSched.json(), {
      ok: true,
      key: 'updatePolicy.schedule',
      cleared: true,
      value: commonSchedule,
      from: 'common',
      issuer: 'NERV-01',
      seq: 1,
    });
    assert.deepEqual(readConfig(home).updatePolicy?.schedule, commonSchedule);
    // Clearing again is idempotent, and later common edits now apply here.
    const repeat = await call('DELETE', '/api/settings/common/overrides/timeZone');
    assert.equal(repeat.status, 200);
    assert.equal(((await repeat.json()) as { cleared: boolean }).cleared, false);
    assert.equal((await call('PUT', '/api/settings/common', { values: { timeZone: 'Europe/Madrid' } })).status, 200);
    assert.equal(runtime.scheduleSettings().timeZone, 'Europe/Madrid');
  },
);
