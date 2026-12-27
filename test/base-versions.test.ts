// F-163-T02: the version each base runs: said in its heartbeat health, listed by GET /api/bases, shown beside each base.
// Invented versions and bases; nothing reaches a network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basesView } from '../src/bases-view.ts';
import { buildInfo } from '../src/build.ts';
import { sanitizeHealth } from '../src/kaji-link.ts';
import { RuntimeBases } from '../src/runtime-bases.ts';
import { BaseSwitch } from '../web/src/base-switch.ts';

const registered = [
  { baseId: 'NERV-01', publicKey: 'k1', address: '100.64.0.1', status: 'enrolled' },
  { baseId: 'NERV-02', publicKey: 'k2', address: '100.64.0.2', status: 'enrolled' },
  { baseId: 'NERV-03', publicKey: 'k3', address: '100.64.0.3', status: 'enrolled' },
];

function controller() {
  return new RuntimeBases({
    kaji: {
      bases: async () => registered,
      lastSeen: async () => ({ 'NERV-02': new Date().toISOString(), 'NERV-03': new Date().toISOString() }),
    },
    getSelfKey: () => 'k1',
    health: async () => ({ processes: {}, degraded: [] }),
    channelFreshMs: () => 60_000,
  } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
}

test('F-163-T02: a heartbeat health keeps a well-formed version and drops the rest', () => {
  assert.deepEqual(sanitizeHealth({ state: 'online', reasons: [], version: '1.482' }), {
    state: 'online',
    reasons: [],
    version: '1.482',
  });
  assert.equal(sanitizeHealth({ state: 'online', version: 'x'.repeat(40) })?.version, undefined);
  assert.equal(sanitizeHealth({ state: 'online', version: '1.2\n<b>' })?.version, undefined);
  assert.equal(sanitizeHealth({ state: 'online', version: 7 })?.version, undefined);
});

test('F-163-T02: GET /api/bases carries each base’s version: its own as the service reports it, a peer’s as heard', async () => {
  const bases = controller();
  bases.notePeerHealth('NERV-02', { state: 'online', reasons: [], version: '1.401', at: new Date().toISOString() });
  const list = await bases.bases();
  const by = (id: string) => list.find((b) => b.baseId === id) as unknown as { version?: string };
  assert.equal(by('NERV-01').version, buildInfo().version);
  assert.equal(by('NERV-02').version, '1.401');
  assert.equal(by('NERV-03').version, undefined, 'an older base that says none shows none');
});

test('F-163-T02: a base that went offline keeps the version it said last', async () => {
  const bases = controller();
  const before = new Date(Date.now() - 3_600_000).toISOString();
  bases.notePeerHealth('NERV-02', { state: 'online', reasons: [], version: '1.401', at: before });
  const lab = (await bases.bases()).find((b) => b.baseId === 'NERV-02');
  assert.equal(lab?.health, null);
  assert.equal(lab?.version, '1.401');
});

test('F-163-T02: the base cards show the version, in English and Italian', () => {
  const body = [
    { baseId: 'NERV-01', name: 'Home', status: 'enrolled', online: true, self: true, version: '1.482' },
    { baseId: 'NERV-02', name: 'Lab', status: 'enrolled', online: true, version: '1.401' },
    { baseId: 'NERV-03', name: 'Old', status: 'enrolled', online: true },
  ];
  const at = { now: Date.now() };
  const en = basesView(body, 'en', at).rows;
  const it = basesView(body, 'it', at).rows;
  assert.match(en[0]!.where, /version 1\.482/);
  assert.match(en[1]!.where, /version 1\.401/);
  assert.doesNotMatch(en[2]!.where, /version/);
  assert.match(it[0]!.where, /versione 1\.482/);
  assert.match(it[1]!.where, /versione 1\.401/);
});

test('F-163-T02: the switcher keeps each listed base’s version', () => {
  const sw = new BaseSwitch({
    fetch: (async () => new Response('{}')) as typeof fetch,
    storage: () => undefined,
    navigate: () => undefined,
    protocol: 'https:',
  });
  sw.remember([
    { baseId: 'NERV-01', self: true, version: '1.482' },
    { baseId: 'NERV-02', online: true, dashboard: 'https://nerv-02.tail1234.ts.net', version: '1.401' },
    { baseId: 'NERV-03', online: true, version: 'x'.repeat(40) },
  ]);
  const by = (id: string) => sw.listed().find((b) => b.baseId === id);
  assert.equal(by('NERV-01')?.version, '1.482');
  assert.equal(by('NERV-02')?.version, '1.401');
  assert.equal(by('NERV-03')?.version, undefined);
});
