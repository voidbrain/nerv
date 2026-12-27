// F-163-T07: each base has a default dashboard colour: from its config, else by its id; said to its peers, listed by
// GET /api/bases and kept with the cached list. Invented bases; nothing reaches a network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateBase } from '../src/config.ts';
import { baseAccent, themeChoice } from '../src/dashboard-theme.ts';
import { sanitizeHealth } from '../src/kaji-link.ts';
import { RuntimeBases } from '../src/runtime-bases.ts';
import { BASES_KEY, BaseSwitch } from '../web/src/base-switch.ts';

const registered = [
  { baseId: 'LAB-07', publicKey: 'k1', address: '100.64.0.1', status: 'enrolled' },
  { baseId: 'LAB-08', publicKey: 'k2', address: '100.64.0.2', status: 'enrolled' },
  { baseId: 'NERV-03', publicKey: 'k3', address: '100.64.0.3', status: 'enrolled' },
];

test('F-163-T07: the owner’s three bases have their colours; another base is orange; a said colour wins', () => {
  assert.equal(baseAccent('NERV-01'), 'orange');
  assert.equal(baseAccent('NERV-02'), 'ochre');
  assert.equal(baseAccent('NERV-03'), 'green');
  assert.equal(baseAccent('LAB-07'), 'orange');
  assert.equal(baseAccent('NERV-02', 'violet'), 'violet');
  assert.equal(baseAccent('NERV-02', 'toString'), 'ochre', 'an unknown colour is no colour');
});

test('F-163-T07: the base’s config takes one of the accents and nothing else', () => {
  assert.deepEqual(validateBase({ id: 'LAB-07', name: 'Lab', accent: 'green' }), {
    id: 'LAB-07',
    name: 'Lab',
    accent: 'green',
  });
  assert.deepEqual(validateBase({ id: 'LAB-07', name: 'Lab' }), { id: 'LAB-07', name: 'Lab' });
  assert.throws(() => validateBase({ id: 'LAB-07', name: 'Lab', accent: '#ff0000' }), /accent/);
});

test('F-163-T07: a heartbeat health keeps a known colour and drops the rest', () => {
  assert.equal(sanitizeHealth({ state: 'online', accent: 'ochre' })?.accent, 'ochre');
  assert.ok(!('accent' in sanitizeHealth({ state: 'online', accent: 'url(x)' })!));
});

test('F-163-T07: GET /api/bases gives each base its colour: its own from config, a peer’s as heard, else by its id', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-base-accent-'));
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ base: { id: 'LAB-07', name: 'Lab', accent: 'violet' } }));
    const bases = new RuntimeBases({
      home,
      kaji: { bases: async () => registered, lastSeen: async () => ({}) },
      getSelfKey: () => 'k1',
      health: async () => ({ processes: {}, degraded: [] }),
      channelFreshMs: () => 60_000,
    } as unknown as ConstructorParameters<typeof RuntimeBases>[0]);
    assert.equal((await bases.baseHealth()).accent, 'violet', 'what this base says to its peers');
    bases.notePeerHealth('LAB-08', { state: 'online', reasons: [], accent: 'ochre', at: '2026-12-27T08:00:00.000Z' });
    const list = (await bases.bases()) as { baseId: string; accent?: string }[];
    assert.deepEqual(
      list.map((b) => [b.baseId, b.accent]),
      [
        ['LAB-07', 'violet'],
        ['LAB-08', 'ochre'],
        ['NERV-03', 'green'],
      ],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-163-T07: a stored choice without a colour takes the base’s; a chosen colour is kept', () => {
  assert.equal(themeChoice({ mode: 'light' }, 'green').accent, 'green');
  assert.equal(themeChoice(null, 'ochre').accent, 'ochre');
  assert.equal(themeChoice({ accent: 'orange' }, 'green').accent, 'orange');
});

test('F-163-T07: the cached list keeps each base’s colour, this base’s before the first read too', () => {
  const data = new Map<string, string>();
  const make = () =>
    new BaseSwitch({
      fetch: (async () => new Response('{}')) as typeof fetch,
      storage: () => ({
        getItem: (k) => data.get(k) ?? null,
        setItem: (k, v) => void data.set(k, v),
        removeItem: (k) => void data.delete(k),
      }),
      navigate: () => undefined,
      protocol: 'https:',
    });
  const first = make();
  assert.equal(first.accent(), 'orange', 'nothing known yet');
  first.remember([
    { baseId: 'LAB-07', self: true, accent: 'violet' },
    { baseId: 'LAB-08', accent: 'no-colour' },
    { baseId: 'NERV-03' },
  ]);
  assert.equal(first.accent(), 'violet');
  const later = make();
  assert.equal(later.accent(), 'violet');
  assert.deepEqual(
    later.known().map((b) => b.accent),
    ['violet', 'orange', 'green'],
  );
  data.set(BASES_KEY, JSON.stringify([{ baseId: 'NERV-02', self: true }]));
  assert.equal(make().accent(), 'ochre', 'a list kept before this change has no colours');
});
