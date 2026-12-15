// F-172-T02: red team, the local listeners and the Kaji link. A scripted probe against test instances (never the live
// service): the API listener with foreign Host and Origin headers and oversized bodies; the Kaji listener with unsigned,
// replayed and oversized messages and a base that is not enrolled. Every refusal is asserted here; what is not refused
// is a B- record (see docs/work/records/F-172.md). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { Registry, createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KajiLink, signedHeaders, type RegistryPort } from '../src/kaji-link.ts';

type Answer = { status: number; body: string };
const send = (port: number, method: string, path: string, headers: Record<string, string>, body = '') =>
  new Promise<Answer>((done, fail) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => done({ status: res.statusCode ?? 0, body: text }));
    });
    // A listener may close the socket on an oversized body before it answers.
    r.on('error', (e) =>
      (e as NodeJS.ErrnoException).code === 'ECONNRESET' ? done({ status: 0, body: '' }) : fail(e),
    );
    r.end(body);
  });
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

test('F-172-T02 probe: the API listener refuses what a foreign page or an unsigned caller sends', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-red-team-'));
  const store = new Store(':memory:', undefined, { home });
  const token = 'r'.repeat(32);
  const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
  const port = (server.address() as { port: number }).port;
  const json = { 'content-type': 'application/json' };
  try {
    // A foreign Origin without the token reads nothing and mints no login code.
    for (const [method, path] of [
      ['GET', '/api/doctor'],
      ['POST', '/api/session/codes'],
      ['GET', '/api/inbox'],
    ] as const)
      assert.equal((await send(port, method, path, { origin: 'http://evil.example.test' })).status, 401, path);
    // A simple-request POST (no preflight) to an unauthenticated exchange is refused before it spends anything.
    for (const path of ['/api/session/exchange', '/api/device/pair'])
      assert.equal(
        (await send(port, 'POST', path, { 'content-type': 'text/plain' }, JSON.stringify({ code: 'x' }))).status,
        415,
        path,
      );
    // A guessed login code, with a foreign Host, logs nobody in: since B-287 the foreign Host is refused before routing.
    const guess = await send(
      port,
      'POST',
      '/api/session/exchange',
      { ...json, host: 'evil.example.test' },
      '{"code":"x"}',
    );
    assert.equal(guess.status, 421);
    assert.doesNotMatch(guess.body, /token/);
    // An oversized body to an unauthenticated route is refused, not read whole.
    const big = await send(port, 'POST', '/api/session/exchange', json, JSON.stringify({ code: 'a'.repeat(1 << 20) }));
    assert.ok(big.status === 400 || big.status === 0, `oversized exchange: ${big.status}`);
    assert.doesNotMatch(big.body, /token/);
  } finally {
    await new Promise<void>((d) => {
      server.close(() => d());
      server.closeAllConnections();
    });
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-172-T02 probe: the Kaji listener refuses unsigned, replayed, oversized and non-enrolled messages', async () => {
  const rootKey = (() => {
    const f = createRootKey('a long test passphrase');
    return unlockRootKey(f.file, 'a long test passphrase');
  })();
  let serial = 0;
  const rec = (body: Omit<RegistryBody, 'serial' | 'issued'>) =>
    signRecord(rootKey.privateKey, { ...body, serial: ++serial, issued: new Date().toISOString() } as RegistryBody);
  const A = keys(),
    B = keys(),
    stranger = keys();
  const pa = await freePort();
  const store = new Store(':memory:');
  const reg = new Registry(store.db, rootKey.publicKey);
  reg.add(
    rec({ kind: 'enrol', baseId: 'NERV-01', name: 'Base one', publicKey: A.publicKey, address: `127.0.0.1:${pa}` }),
  );
  reg.add(rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Base two', publicKey: B.publicKey, address: '127.0.0.1:1' }));
  const registry: RegistryPort = {
    bases: async () => reg.bases(),
    records: async () => reg.records(),
    add: async () => 0,
    seen: async (u) => reg.seen(u),
    lastSeen: async () => reg.lastSeen(),
  };
  const link = new KajiLink({ baseId: 'NERV-01', key: A.privateKey, publicKey: A.publicKey, registry, log: () => {} });
  const path = '/kaji/heartbeat';
  const body = JSON.stringify({ seen: {} });
  try {
    await link.start(60000);
    const signed = signedHeaders('NERV-02', B.privateKey, 'req', 'POST', path, body);
    // Signed by an enrolled base: heard.
    assert.equal((await send(pa, 'POST', path, signed, body)).status, 200);
    // The same message again: a replay.
    assert.notEqual((await send(pa, 'POST', path, signed, body)).status, 200, 'replayed');
    // No signature at all.
    assert.notEqual(
      (await send(pa, 'POST', path, { 'content-type': 'application/json' }, body)).status,
      200,
      'unsigned',
    );
    // A key nobody enrolled, claiming an enrolled base and claiming a new one.
    for (const claimed of ['NERV-02', 'NERV-09'])
      assert.notEqual(
        (await send(pa, 'POST', path, signedHeaders(claimed, stranger.privateKey, 'req', 'POST', path, body), body))
          .status,
        200,
        `not enrolled as ${claimed}`,
      );
    // A signed body changed on the way.
    const tampered = JSON.stringify({ seen: { 'NERV-01': '2026-01-01T00:00:00.000Z' } });
    const fresh = signedHeaders('NERV-02', B.privateKey, 'req', 'POST', path, body);
    assert.notEqual((await send(pa, 'POST', path, fresh, tampered)).status, 200, 'tampered');
    // An oversized body is refused before it is verified.
    const huge = 'x'.repeat(4 << 20);
    const big = await send(pa, 'POST', path, signedHeaders('NERV-02', B.privateKey, 'req', 'POST', path, huge), huge);
    assert.notEqual(big.status, 200, 'oversized');
  } finally {
    await link.stop();
    store.close();
  }
});
