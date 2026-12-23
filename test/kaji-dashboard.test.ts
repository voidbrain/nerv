import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../src/server.ts';
import { createRootKey, signRecord, unlockRootKey, type RegistryBody } from '../src/kaji.ts';
import { KajiLink } from '../src/kaji-link.ts';
import { enrolBases } from './fixtures/enrol.ts';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => Promise<boolean> | boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(25);
  }
}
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

test(
  'F-163-T01: each base announces its https dashboard origin in its signed heartbeat; the receiver validates it, /api/bases carries it, /api/alive answers the base id only',
  { timeout: 30000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const A = keys(),
      B = keys();
    const pa = await freePort(),
      pb = await freePort();
    const ha = mkdtempSync(join(tmpdir(), 'nerv-kd-a-')),
      hb = mkdtempSync(join(tmpdir(), 'nerv-kd-b-'));
    writeFileSync(
      join(ha, 'config.json'),
      JSON.stringify({ base: { id: 'NERV-01', name: 'Neo Tokyo-3' }, kaji: { root: root.publicKey } }),
    );
    writeFileSync(
      join(hb, 'config.json'),
      JSON.stringify({ base: { id: 'NERV-02', name: 'Tabgha' }, kaji: { root: root.publicKey } }),
    );
    const records = [
      rec({
        kind: 'enrol',
        baseId: 'NERV-01',
        name: 'Neo Tokyo-3',
        publicKey: A.publicKey,
        address: `127.0.0.1:${pa}`,
      }),
      rec({ kind: 'enrol', baseId: 'NERV-02', name: 'Tabgha', publicKey: B.publicKey, address: `127.0.0.1:${pb}` }),
    ];
    const a = new Runtime(join(ha, 'nerv.sqlite'), undefined, ha),
      b = new Runtime(join(hb, 'nerv.sqlite'), undefined, hb);
    const links: KajiLink[] = [];
    try {
      await a.ready();
      await b.ready();
      assert.equal(await enrolBases(a, records), 2);
      assert.equal(await enrolBases(b, records), 2);
      a.setBaseKey(A.publicKey);
      b.setBaseKey(B.publicKey);
      const originA = 'https://nerv-01.example.ts.net';
      const originB = 'https://nerv-02.example.ts.net';
      let announcedByB = 'javascript:alert(1)';
      a.setDashboardOrigin(() => originA);
      b.setDashboardOrigin(() => announcedByB);
      for (const [r, id, k, own] of [
        [a, 'NERV-01', A, () => originA],
        [b, 'NERV-02', B, () => announcedByB],
      ] as const)
        links.push(
          new KajiLink({
            baseId: id,
            key: k.privateKey,
            publicKey: k.publicKey,
            registry: r.kaji,
            log: () => {},
            dashboard: own,
            onDashboard: (peer: string, origin: string | null) => r.notePeerDashboard(peer, origin),
          } as ConstructorParameters<typeof KajiLink>[0]),
        );
      for (const l of links) await l.start(200);
      type Entry = { baseId: string; online: boolean; dashboard?: string };
      const entry = async (r: typeof a, id: string) => ((await r.bases()) as Entry[]).find((x) => x.baseId === id)!;
      await until(async () => (await entry(a, 'NERV-02')).online);
      assert.equal((await entry(a, 'NERV-02')).dashboard, undefined, 'a malformed announcement is not kept');
      announcedByB = originB;
      await until(async () => (await entry(a, 'NERV-02')).dashboard === originB);
      await until(async () => (await entry(b, 'NERV-01')).dashboard === originA);
      assert.equal((await entry(a, 'NERV-01')).dashboard, originA, 'a base lists its own announced origin');
      const api = makeServer(a, 'a'.repeat(32));
      await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
      const base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
      try {
        const listed = (await (
          await fetch(base + '/api/bases', { headers: { authorization: 'Bearer ' + 'a'.repeat(32) } })
        ).json()) as Entry[];
        assert.equal(listed.find((x) => x.baseId === 'NERV-02')?.dashboard, originB);
        // /api/alive: no token, the base id only, never cached, CORS limited to the known bases' origins.
        const known = await fetch(base + '/api/alive', { headers: { origin: originB } });
        assert.equal(known.status, 200);
        assert.deepEqual(await known.json(), { ok: true, base: 'NERV-01' });
        assert.equal(known.headers.get('cache-control'), 'no-store');
        assert.equal(known.headers.get('access-control-allow-origin'), originB);
        assert.equal(known.headers.get('access-control-allow-credentials'), null);
        assert.match(known.headers.get('vary') ?? '', /Origin/i);
        const stranger = await fetch(base + '/api/alive', { headers: { origin: 'https://evil.example' } });
        assert.equal(stranger.status, 200);
        assert.equal(stranger.headers.get('access-control-allow-origin'), null);
      } finally {
        await new Promise<void>((done) => api.close(() => done()));
      }
    } finally {
      for (const l of links) await l.stop();
      await a.close();
      await b.close();
      rmSync(ha, { recursive: true, force: true });
      rmSync(hb, { recursive: true, force: true });
    }
  },
);
