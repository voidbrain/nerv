// F-163-T01, review of #2247: what a base accepts as another base's dashboard address, what its public answers cost, and
// which bases the phone's switcher lists. Invented bases; nothing reaches a network.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sanitizeDashboard } from '../src/kaji-link.ts';
import { tailnetNames } from '../src/pairing-qr.ts';
import { RuntimeBases } from '../src/runtime-bases.ts';
import { makeServer } from '../src/server.ts';
import { BASES_KEY, BaseSwitch } from '../web/src/base-switch.ts';

const TAILNET = 'tail1234.ts.net';
const ONE = `https://nerv-01.${TAILNET}`;
const TWO = `https://nerv-02.${TAILNET}`;

test('F-163-T01: only a plain https origin is kept from a heartbeat', () => {
  assert.equal(sanitizeDashboard(TWO), TWO);
  assert.equal(sanitizeDashboard(TWO + ':8443'), TWO + ':8443');
  for (const bad of [
    `http://nerv-02.${TAILNET}`,
    'https://127.0.0.1:4777',
    'https://a;sandbox;b.example',
    'https://a,sandbox',
    'https://*',
    `https://*.${TAILNET}`,
    `https://nerv 02.${TAILNET}`,
    `https://user:pass@nerv-02.${TAILNET}`,
    `https://user@nerv-02.${TAILNET}`,
    `${TWO}/`,
    `${TWO}/path`,
    `${TWO}?q`,
    `${TWO}#f`,
    `${TWO}:`,
    `${TWO}:0`,
    `${TWO}:0443`,
    `${TWO}:443`,
    `${TWO}:99999`,
    `${TWO}:*`,
    `${TWO}\n`,
    ` ${TWO}`,
    "https://nerv'02.example.org",
    'https://-nerv.example.org',
    'https://nerv..example.org',
    'https://[::1]',
    `HTTPS://nerv-02.${TAILNET}`,
    { toString: () => TWO },
  ])
    assert.equal(sanitizeDashboard(bad), undefined, String(bad));
});

interface Registered {
  baseId: string;
  publicKey: string;
  address: string;
  status: 'enrolled' | 'revoked';
}
const registered = (): Registered[] => [
  { baseId: 'NERV-01', publicKey: 'k1', address: '100.64.0.1', status: 'enrolled' },
  { baseId: 'NERV-02', publicKey: 'k2', address: '100.64.0.2:4318', status: 'enrolled' },
  { baseId: 'NERV-03', publicKey: 'k3', address: '100.64.0.3', status: 'enrolled' },
];
const tailnet = async () => ({
  self: `nerv-01.${TAILNET}`,
  addresses: new Map([
    [`nerv-01.${TAILNET}`, ['100.64.0.1']],
    [`nerv-02.${TAILNET}`, ['100.64.0.2', 'fd7a::2']],
    [`nerv-03.${TAILNET}`, ['100.64.0.3']],
    ['shared.other99.ts.net', ['100.64.0.2']],
  ]),
});
function controller(home: string | undefined, list: () => Promise<Registered[]>, log: string[] = []) {
  const bases = new RuntimeBases({
    home,
    kaji: { bases: list },
    getSelfKey: () => 'k1',
    log: (line: string) => void log.push(line),
  } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
  bases.setDashboardOrigin(() => ONE, tailnet);
  return bases;
}
const settle = () => new Promise((done) => setTimeout(done, 20));

test('F-163-T01: a base may announce only its own address in this tailnet; the rest is refused', async () => {
  const log: string[] = [];
  const bases = controller(undefined, async () => registered(), log);
  for (const bad of [`https://nerv-03.${TAILNET}`, ONE, 'https://shared.other99.ts.net', 'https://evil.example.org']) {
    await bases.notePeerDashboard('NERV-02', bad);
    await bases.notePeerDashboard('NERV-02', bad);
  }
  await bases.notePeerDashboard('NERV-02', null);
  await bases.notePeerDashboard('NERV-09', `https://nerv-03.${TAILNET}`);
  assert.deepEqual(bases.dashboards().origins, []);
  assert.equal(log.length, 4, log.join('\n')); // one line for each reason
  await bases.notePeerDashboard('NERV-02', TWO + ':8443');
  assert.deepEqual(bases.dashboards(), { self: 'NERV-01', origins: [TWO + ':8443'] });
});

test('F-163-T08: a refusal is logged at most once per hour for each base and reason', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T09:00:00Z') });
  const log: string[] = [];
  const bases = controller(undefined, async () => registered(), log);
  let asked = true;
  bases.setDashboardOrigin(
    () => ONE,
    async () => (asked ? tailnet() : undefined),
  );
  const announce = async () => {
    for (let i = 0; i < 5; i++) await bases.notePeerDashboard('NERV-02', `https://host${i}.example.org`);
    await bases.notePeerDashboard('NERV-02', null);
    await bases.notePeerDashboard('NERV-02', ONE);
    await bases.notePeerDashboard('NERV-02', `https://nerv-03.${TAILNET}`);
    await bases.notePeerDashboard('NERV-02', TWO);
    asked = false;
    await bases.notePeerDashboard('NERV-02', TWO);
    asked = true;
    return log.splice(0);
  };
  const each = [
    'Dashboard address of NERV-02 refused (https://host0.example.org): it is not in this tailnet.',
    'Dashboard address of NERV-02 refused: it is not a plain https address.',
    `Dashboard address of NERV-02 refused (${ONE}): it is this base.`,
    `Dashboard address of NERV-02 refused (https://nerv-03.${TAILNET}): it is not its own.`,
    `Dashboard address of NERV-02 refused (${TWO}): this base cannot ask Tailscale whose address it is.`,
  ];
  assert.deepEqual(await announce(), each);
  t.mock.timers.tick(59 * 60_000);
  assert.deepEqual(await announce(), []);
  await bases.notePeerDashboard('NERV-03', ONE);
  assert.deepEqual(log.splice(0), [`Dashboard address of NERV-03 refused (${ONE}): it is this base.`]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await announce(), each);
});

test('F-163-T08: a kept address that is no longer the base own is dropped at once, but not when Tailscale cannot be asked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-base-addresses-'));
  const known = await tailnet();
  const moved = new Map(known.addresses).set(`nerv-02.${TAILNET}`, ['100.64.0.9']);
  const renamed = { ...known, self: 'nerv-01.other99.ts.net' };
  try {
    // Whatever the base announces next (the same address, another bad one, a malformed one), the kept one is checked.
    for (const [names, next] of [
      [{ ...known, addresses: moved }, TWO],
      [{ ...known, addresses: moved }, 'https://evil.example.org'],
      [{ ...known, addresses: moved }, null],
      [renamed, TWO],
    ] as const) {
      let answer: Awaited<ReturnType<typeof tailnet>> | undefined = known;
      const bases = controller(home, async () => registered());
      bases.setDashboardOrigin(
        () => ONE,
        async () => answer,
      );
      await bases.notePeerDashboard('NERV-02', TWO);
      answer = undefined;
      await bases.notePeerDashboard('NERV-02', TWO);
      assert.deepEqual(bases.dashboards().origins, [TWO], 'Tailscale cannot be asked');
      answer = known;
      await bases.notePeerDashboard('NERV-02', 'https://evil.example.org');
      assert.deepEqual(bases.dashboards().origins, [TWO], 'another address is refused, the kept one is still its own');
      answer = names;
      await bases.notePeerDashboard('NERV-02', next);
      assert.deepEqual(bases.dashboards().origins, [], String(next));
      assert.doesNotMatch(readFileSync(join(home, 'base-dashboards.json'), 'utf8'), /nerv-02/);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-163-T08: a base revoked while Tailscale is asked is not written back', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-base-addresses-'));
  try {
    for (const after of ['revoked', 'registry down'] as const) {
      let changed = false;
      const bases = new RuntimeBases({
        home,
        kaji: {
          bases: async () => {
            if (changed && after === 'registry down') throw new Error(after);
            return registered().map((b) => (changed && b.baseId === 'NERV-02' ? { ...b, status: 'revoked' } : b));
          },
        },
        getSelfKey: () => 'k1',
      } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
      bases.setDashboardOrigin(
        () => ONE,
        async () => {
          changed = true;
          return tailnet();
        },
      );
      await bases.notePeerDashboard('NERV-02', TWO);
      assert.deepEqual(bases.dashboards().origins, [], after);
      assert.ok(!existsSync(join(home, 'base-dashboards.json')), after);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-163-T08: a base revoked while two bases are checked at once is not written back', async () => {
  let revoked = false;
  const waiting: (() => void)[] = [];
  const bases = new RuntimeBases({
    home: undefined,
    kaji: {
      bases: () => {
        const list = registered().map((b) => (revoked && b.baseId === 'NERV-02' ? { ...b, status: 'revoked' } : b));
        return revoked ? new Promise((done) => waiting.push(() => done(list))) : Promise.resolve(list);
      },
    },
    getSelfKey: () => 'k1',
  } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
  bases.setDashboardOrigin(
    () => ONE,
    async () => {
      revoked = true;
      return tailnet();
    },
  );
  const both = [bases.notePeerDashboard('NERV-02', TWO), bases.notePeerDashboard('NERV-02', TWO)];
  await settle();
  assert.equal(waiting.length, 2);
  waiting[0]!(); // the first read answers while the second, newer one is still under way
  await settle();
  assert.deepEqual(bases.dashboards().origins, []);
  waiting[1]!();
  await Promise.all(both);
  assert.deepEqual(bases.dashboards().origins, []);
});

test('F-163-T01: heard addresses survive a restart, and leave the disk when their base is revoked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-base-addresses-'));
  const file = join(home, 'base-dashboards.json');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ base: { id: 'NERV-01', name: 'One' } }));
  try {
    const first = controller(home, async () => registered());
    await first.notePeerDashboard('NERV-02', TWO);
    await first.notePeerDashboard('NERV-03', `https://nerv-03.${TAILNET}`);

    // Restarted with a registry that fails: the last list answers, and the base still says who it is.
    const second = controller(home, async () => {
      throw new Error('registry down');
    });
    assert.deepEqual(second.dashboards(), { self: 'NERV-01', origins: [TWO, `https://nerv-03.${TAILNET}`] });
    await settle();
    assert.deepEqual(second.dashboards(), { self: 'NERV-01', origins: [TWO, `https://nerv-03.${TAILNET}`] });

    // NERV-02 is revoked; NERV-03 was enrolled again with another key.
    const third = controller(home, async () =>
      registered().map((b) =>
        b.baseId === 'NERV-02' ? { ...b, status: 'revoked' } : b.baseId === 'NERV-03' ? { ...b, publicKey: 'new' } : b,
      ),
    );
    third.dashboards();
    await settle();
    assert.deepEqual(third.dashboards().origins, []);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /nerv-0[23]/);

    // A file changed by hand is checked again when read.
    const entry = (origin: string) => ({ origin, publicKey: 'k2' });
    writeFileSync(file, JSON.stringify({ 'NERV-02': entry('https://a;sandbox;b.example'), 'NERV-03': entry(TWO) }));
    assert.deepEqual(controller(home, async () => registered()).dashboards().origins, [TWO]);
    writeFileSync(file, '{');
    assert.deepEqual(controller(home, async () => registered()).dashboards().origins, []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-163-T01: the public answers never wait for the registry and read it at most once in 10 s', async () => {
  let reads = 0;
  const bases = controller(undefined, () => {
    reads++;
    return new Promise(() => {});
  });
  for (let i = 0; i < 5; i++) assert.deepEqual(bases.dashboards().origins, []);
  assert.equal(reads, 1);
});

test('F-163-T01: the tailnet names and addresses come from tailscale status', async () => {
  const status = {
    Self: { DNSName: `nerv-01.${TAILNET}.`, TailscaleIPs: ['100.64.0.1'] },
    Peer: { a: { DNSName: `NERV-02.${TAILNET}.`, TailscaleIPs: ['100.64.0.2'] }, b: { DNSName: 7 } },
  };
  const names = await tailnetNames(async () => JSON.stringify(status));
  assert.equal(names?.self, `nerv-01.${TAILNET}`);
  assert.deepEqual(
    [...names!.addresses],
    [
      [`nerv-01.${TAILNET}`, ['100.64.0.1']],
      [`nerv-02.${TAILNET}`, ['100.64.0.2']],
    ],
  );
  assert.equal(await tailnetNames(async () => 'no tailscale'), undefined);
});

test('F-163-T01: a page may ask only the known bases, each checked again where the header is written', async () => {
  const web = mkdtempSync(join(tmpdir(), 'nerv-base-addresses-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>NERV</title>');
  let full = 0;
  const store = {
    bases: async () => {
      full++;
      return [];
    },
    dashboards: () => ({
      self: 'NERV-01',
      origins: [TWO, 'https://a;sandbox;b.example', 'https://a,sandbox', 'https://*'],
    }),
  };
  const server = makeServer(store as never, 't'.repeat(32), {
    webRoot: web,
    hostNames: async () => [`nerv-01.${TAILNET}`],
  } as never);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const get = (path: string, headers: Record<string, string>) =>
    new Promise<{ csp: string; cors?: string; body: string }>((done, fail) =>
      request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', path, headers }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () =>
          done({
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
    const alive = await get('/api/alive', { origin: TWO });
    assert.deepEqual(JSON.parse(alive.body), { ok: true, base: 'NERV-01' });
    assert.equal(alive.cors, TWO);
    const page = await get('/', { host: `nerv-01.${TAILNET}` });
    assert.equal(/connect-src ([^;]*);/.exec(page.csp)?.[1], `'self' ${TWO}`, page.csp);
    // F-216-T04 (deliberate): font-src is the ninth, for the code editor's icons.
    assert.equal(page.csp.split(';').length, 9, page.csp);
    assert.equal(full, 0, 'the full base list is never built for an answer without a credential');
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
