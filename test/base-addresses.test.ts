// F-163-T01, review of #2247: what a base accepts as another base's dashboard address, what its public answers cost, and
// which bases the phone's switcher lists. Invented bases; nothing reaches a network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sanitizeDashboard } from '../src/kaji-link.ts';
import { RuntimeBases } from '../src/runtime-bases.ts';
import { makeServer } from '../src/server.ts';
import { BASES_KEY, BaseSwitch } from '../web/src/base-switch.ts';

const TAILNET = 'tail1234.ts.net';
const ONE = `https://nerv-01.${TAILNET}`;
const TWO = `https://nerv-02.${TAILNET}`;

test('F-163-T01: only an https dashboard origin is kept from a heartbeat', () => {
  assert.equal(sanitizeDashboard(TWO), TWO);
  assert.equal(sanitizeDashboard(`http://nerv-02.${TAILNET}`), undefined);
  assert.equal(sanitizeDashboard('https://127.0.0.1:4777'), undefined);
});

test('F-163-T01: the public answers read the enrolled bases at most once in 10 s and never a revoked base', async () => {
  let reads = 0;
  const bases = new RuntimeBases({
    kaji: {
      bases: async () => {
        reads++;
        return [
          { baseId: 'NERV-01', publicKey: 'k1', status: 'enrolled' },
          { baseId: 'NERV-02', publicKey: 'k2', status: 'enrolled' },
          { baseId: 'NERV-03', publicKey: 'k3', status: 'revoked' },
        ];
      },
    },
    getSelfKey: () => 'k1',
  } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
  bases.setDashboardOrigin(() => ONE);
  const expected = { self: 'NERV-01', origins: [] as string[] };
  assert.deepEqual(await bases.dashboards(), expected);
  bases.notePeerDashboard('NERV-02', TWO);
  bases.notePeerDashboard('NERV-03', `https://nerv-03.${TAILNET}`);
  assert.deepEqual(await bases.dashboards(), { self: 'NERV-01', origins: [TWO] }, 'a new address shows at once');
  assert.equal(reads, 1);
});

test('F-163-T01: a page and /api/alive never build the full base list, and the page may ask its own tailnet', async () => {
  const web = mkdtempSync(join(tmpdir(), 'nerv-base-addresses-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>NERV</title>');
  let full = 0;
  const store = {
    bases: async () => {
      full++;
      return [];
    },
    dashboards: async () => ({ self: 'NERV-01', origins: ['https://base.example.org'] }),
  };
  const server = makeServer(store as never, 't'.repeat(32), {
    webRoot: web,
    hostNames: async () => [`nerv-01.${TAILNET}`],
  } as never);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const get = (path: string, headers: Record<string, string>) =>
    new Promise<{ status?: number; csp: string; cors?: string; body: string }>((done, fail) =>
      request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', path, headers }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () =>
          done({
            status: res.statusCode,
            csp: String(res.headers['content-security-policy']),
            cors: res.headers['access-control-allow-origin'],
            body,
          }),
        );
      })
        .on('error', fail)
        .end(),
    );
  try {
    const alive = await get('/api/alive', { origin: 'https://base.example.org' });
    assert.deepEqual(JSON.parse(alive.body), { ok: true, base: 'NERV-01' });
    assert.equal(alive.cors, 'https://base.example.org');
    // The shell the phone caches must be able to ask a base this one had not heard from yet (its CSP is cached with it).
    const page = await get('/', { host: `nerv-01.${TAILNET}` });
    assert.equal(page.status, 200, page.body);
    assert.match(page.csp, /connect-src 'self' https:\/\/\*\.tail1234\.ts\.net https:\/\/base\.example\.org;/);
    const plain = await get('/', {});
    assert.match(plain.csp, /connect-src 'self' https:\/\/base\.example\.org;/);
    assert.equal(full, 0);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(web, { recursive: true, force: true });
  }
});

test('F-163-T01: the switcher lists every enrolled base, and only one that is on with an https address can be chosen', () => {
  const data = new Map<string, string>();
  const gone: string[] = [];
  const bases = new BaseSwitch({
    fetch: (() => Promise.reject(new Error('not asked'))) as unknown as typeof fetch,
    storage: () => ({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    }),
    navigate: (url) => void gone.push(url),
    protocol: 'https:',
  });
  bases.remember([
    { baseId: 'NERV-01', name: 'One', self: true, status: 'enrolled', online: true, dashboard: ONE },
    { baseId: 'NERV-02', name: 'Two', status: 'enrolled', online: true, dashboard: TWO },
    { baseId: 'NERV-03', name: 'Three', status: 'enrolled', online: false, dashboard: `https://nerv-03.${TAILNET}` },
    { baseId: 'NERV-04', name: 'Four', status: 'enrolled', online: true },
    { baseId: 'NERV-05', name: 'Five', status: 'revoked', online: false, dashboard: `https://nerv-05.${TAILNET}` },
  ]);
  assert.deepEqual(
    bases.listed().map((b) => [b.baseId, b.state]),
    [
      ['NERV-01', 'here'],
      ['NERV-02', 'on'],
      ['NERV-03', 'off'],
      ['NERV-04', 'no-address'],
    ],
  );
  assert.ok(!data.get(BASES_KEY)!.includes('online'), 'whether a base is on is not kept');
  bases.choose('NERV-03');
  bases.choose('NERV-04');
  bases.choose('NERV-01');
  assert.deepEqual(gone, []);
  bases.choose('NERV-02');
  assert.deepEqual(gone, [TWO + '/']);
  assert.equal(bases.choice(), 'NERV-02');
});
