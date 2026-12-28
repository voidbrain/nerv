// B-644: why a base in the header's Bases menu has no https address: NERV asks Tailscale from its service, a base says
// when https is not on there, and the menu says the reason. Invented names; no Tailscale is started.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ownDashboard } from '../src/base-own-dashboard.ts';
import { sanitizeHealth } from '../src/kaji-link.ts';
import { tailscaleRunner } from '../src/pairing-qr.ts';
import { RuntimeBases } from '../src/runtime-bases.ts';
import { baseNote } from '../web/src/base-words.ts';
import { BaseSwitch } from '../web/src/base-switch.ts';

const TAILNET = 'tail1234.ts.net';
const ONE = `https://nerv-01.${TAILNET}`;
const TWO = `https://nerv-02.${TAILNET}`;
const STATUS = JSON.stringify({ Self: { DNSName: `nerv-01.${TAILNET}.` } });
const serves = (port: number, at = 443) =>
  JSON.stringify({
    Web: { [`nerv-01.${TAILNET}:${at}`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
  });

const posix = { skip: process.platform === 'win32' ? 'a shell script stands in for the macOS app' : false };

test('B-644: Tailscale is asked as a command line, also from a service without a terminal', posix, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-tailscale-'));
  const program = join(dir, 'Tailscale');
  // As the macOS app's program: without this variable and without a terminal it tries to open its window.
  writeFileSync(
    program,
    '#!/bin/sh\n[ "$TAILSCALE_BE_CLI" = 1 ] || { echo "The Tailscale GUI failed to start" >&2; exit 1; }\necho "asked $*"\n',
  );
  chmodSync(program, 0o755);
  try {
    const run = tailscaleRunner([join(dir, 'none'), program]);
    assert.equal((await run(['status', '--json'])).trim(), 'asked status --json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-644: a base says its tailnet address only while Tailscale serves NERV there; phone.url wins', async () => {
  let now = 0;
  let configured: string | undefined = undefined;
  let serve: string | Error = serves(4317);
  let status: string | Error = STATUS;
  const own = ownDashboard({
    configured: () => configured,
    port: 4317,
    clock: () => now,
    run: async (args) => {
      const out = args[0] === 'status' ? status : serve;
      if (out instanceof Error) throw out;
      return out;
    },
  });
  const said = async () => {
    now += 60_000;
    own.origin();
    await new Promise((done) => setTimeout(done, 5));
    return [own.origin(), own.gap()];
  };
  assert.deepEqual([own.origin(), own.gap()], [undefined, undefined], 'not known yet: it says nothing');
  assert.deepEqual(await said(), [ONE, undefined]);
  serve = serves(4317, 8443);
  assert.deepEqual(await said(), [ONE + ':8443', undefined]);
  for (const none of ['{}', serves(9999)]) {
    serve = none;
    assert.deepEqual(await said(), [undefined, 'off'], none);
  }
  serve = new Error('no answer');
  assert.deepEqual(await said(), [undefined, 'unknown']);
  status = new Error('no Tailscale');
  assert.deepEqual(await said(), [undefined, 'unknown']);
  configured = 'https://phone.example.org';
  assert.deepEqual(await said(), [configured, undefined]);
});

const registered = ['NERV-01', 'NERV-02', 'NERV-03'].map((baseId, i) => ({
  baseId,
  publicKey: `k${i + 1}`,
  address: `100.64.0.${i + 1}`,
  status: 'enrolled',
}));
const names = {
  self: `nerv-01.${TAILNET}`,
  addresses: new Map([[`nerv-02.${TAILNET}`, ['100.64.0.2']]]),
};
function controller(asked: () => typeof names | undefined) {
  const at = new Date().toISOString();
  const bases = new RuntimeBases({
    kaji: { bases: async () => registered, lastSeen: async () => ({ 'NERV-02': at, 'NERV-03': at }) },
    getSelfKey: () => 'k1',
    health: async () => ({ processes: {}, degraded: [] }),
    channelFreshMs: () => 60_000,
    log: () => {},
  } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
  bases.setDashboardOrigin(
    () => undefined,
    async () => asked(),
    () => 'off',
  );
  const of = async (id: string) => {
    const b = (await bases.bases()).find((x) => x.baseId === id) as { dashboard?: string; addressGap?: string };
    return [b.dashboard, b.addressGap];
  };
  return { bases, of };
}

test('B-644: the list says why a base has no address: not asked, not accepted, or not on there', async () => {
  let asked: typeof names | undefined = undefined;
  const { bases, of } = controller(() => asked);
  const health = (gap?: 'off' | 'unknown') =>
    bases.notePeerHealth('NERV-02', {
      state: 'online',
      reasons: [],
      at: new Date().toISOString(),
      ...(gap ? { https: gap } : {}),
    });
  assert.deepEqual(await of('NERV-02'), [undefined, undefined], 'an older base that says nothing');
  await bases.notePeerDashboard('NERV-02', TWO);
  assert.deepEqual(await of('NERV-02'), [undefined, 'cannot-ask']);
  asked = names;
  await bases.notePeerDashboard('NERV-02', `https://nerv-03.${TAILNET}`);
  assert.deepEqual(await of('NERV-02'), [undefined, 'refused']);
  await bases.notePeerDashboard('NERV-02', TWO);
  assert.deepEqual(await of('NERV-02'), [TWO, undefined]);
  health('unknown');
  assert.deepEqual(await of('NERV-02'), [TWO, undefined], 'it could not ask just now: the kept address stays');
  health('off');
  assert.deepEqual(await of('NERV-02'), [undefined, 'off'], 'https was switched off: the kept address leaves');
  health();
  assert.deepEqual(await of('NERV-02'), [undefined, undefined]);
  assert.equal((await bases.baseHealth()).https, 'off', 'this base says its own to the others');
});

test('B-644: only a known word is kept from a heartbeat', () => {
  assert.equal(sanitizeHealth({ state: 'online', https: 'off' })?.https, 'off');
  for (const bad of ['on', '<b>', 7, null]) assert.ok(!('https' in sanitizeHealth({ state: 'online', https: bad })!));
});

test('B-644: the menu says the reason in plain words, in English and Italian, without an address', () => {
  const sw = new BaseSwitch({
    fetch: (async () => new Response('{}')) as typeof fetch,
    storage: () => undefined,
    navigate: () => undefined,
    protocol: 'https:',
  });
  const gaps = ['off', 'unknown', 'cannot-ask', 'refused', 'invented', undefined];
  sw.remember(gaps.map((addressGap, i) => ({ baseId: `NERV-1${i}`, online: true, addressGap })));
  const said = (lang: 'en' | 'it') => sw.listed().map((b) => baseNote(b, lang));
  assert.deepEqual(said('en'), [
    'https is not switched on there',
    'it could not ask Tailscale for its https address',
    'this base could not ask Tailscale whose address it is',
    'this base did not accept its https address',
    'no https address',
    'no https address',
  ]);
  assert.deepEqual(said('it'), [
    'lì https non è attivo',
    'non è riuscita a chiedere a Tailscale il suo indirizzo https',
    'questa base non è riuscita a chiedere a Tailscale di chi è l’indirizzo',
    'questa base non ha accettato il suo indirizzo https',
    'nessun indirizzo https',
    'nessun indirizzo https',
  ]);
});
