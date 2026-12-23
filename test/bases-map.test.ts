// F-130-T32: the bases map's model, as the old dashboard's (live.js applyBases, dashboard.js telegramRoutes). Neutral
// invented bases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basesMap, heartbeats, MIDORI } from '../src/bases-map.ts';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const base = (id: string, over: Record<string, unknown> = {}) => ({
  baseId: id,
  name: id.toLowerCase(),
  status: 'enrolled',
  online: true,
  self: false,
  main: false,
  lastSeen: ago(10),
  health: { state: 'ok', reasons: [] },
  ...over,
});
const map = (body: unknown) => basesMap(body, NOW, 'en')!;
const lines = (body: unknown) => map(body).links.map((l) => `${l.from}>${l.to} ${l.tone}: ${l.state}`);

test('F-130-T32: routes run to the main base, and a mesh line joins each pair of peers in its reported state', () => {
  const body = [
    base('NERV-01', { self: true, main: true }),
    base('NERV-02', { reachable: ['NERV-03'] }),
    base('NERV-03', { reachable: ['NERV-02'], health: { state: 'degraded', reasons: ['disk'] } }),
    base('NERV-04', { online: false }),
    base('NERV-05', { status: 'revoked' }),
  ];
  assert.deepEqual(
    map(body).nodes.map((n) => [n.id, n.tone, n.state]),
    [
      ['NERV-01', 'ok', 'online · main base · this machine'],
      ['NERV-02', 'ok', 'online'],
      ['NERV-03', 'warn', 'degraded'],
      ['NERV-04', 'neutral', 'offline'],
      [MIDORI, 'neutral', 'state unknown'],
    ],
  );
  assert.deepEqual(lines(body), [
    'NERV-02>NERV-01 info: route',
    'NERV-03>NERV-01 info: route',
    'NERV-04>NERV-01 neutral: route, base offline',
    'NERV-02>NERV-03 ok: heartbeats both ways',
    'NERV-02>NERV-04 neutral: heartbeats not reported',
    'NERV-03>NERV-04 neutral: heartbeats not reported',
  ]);
  const oneWay = [base('A', { main: true, self: true }), base('B', { reachable: ['C'] }), base('C', { reachable: [] })];
  assert.equal(lines(oneWay).at(-1), 'B>C warn: heartbeats not both ways');
});

test('F-130-T32: without a main base every pair is a route; with no enrolled base there is no map', () => {
  assert.deepEqual(lines([base('A', { self: true }), base('B'), base('C')]), [
    'A>B info: route',
    'A>C info: route',
    'B>C info: route',
  ]);
  assert.equal(basesMap([base('X', { status: 'revoked' })], NOW, 'en'), null);
  assert.equal(basesMap(null, NOW, 'it'), null);
});

test('F-130-T32: each base keeps its spot on every read, inside the map and apart from the others', () => {
  for (const count of [2, 3, 5, 8]) {
    const list = Array.from({ length: count }, (_, i) => base(`NERV-0${i + 1}`, { self: i === 0 }));
    const nodes = map(list).nodes;
    assert.deepEqual(nodes, map(structuredClone(list)).nodes);
    for (const a of nodes) {
      assert.ok(a.x >= 5 && a.x <= 95 && a.y >= 5 && a.y <= 95, `${a.id} is inside`);
      for (const b of nodes)
        assert.ok(a === b || Math.hypot(a.x - b.x, a.y - b.y) > 8, `${a.id} and ${b.id} of ${count} apart`);
    }
  }
});

test("F-130-T32: Midori's lines start at the bases its routes go through; its state is the freshest report", () => {
  const channel = (over: Record<string, unknown>) => ({ channelFresh: true, channel: { mode: 'local', ...over } });
  const body = [
    base('NERV-01', { self: true, main: true, ...channel({ api: { state: 'responding', at: ago(20) } }) }),
    base('NERV-02', channel({ mode: 'via-main', destination: 'NERV-01' })),
    base('NERV-03', { channelFresh: false, channel: { mode: 'local' } }),
  ];
  assert.deepEqual(
    lines(body).filter((l) => l.includes(MIDORI)),
    [`NERV-01>${MIDORI} ok: Telegram route, responding`],
  );
  assert.match(map(body).label, /3 bases, 2 reported Telegram routes/);
  assert.match(basesMap(body, NOW, 'it')!.label, /3 basi, 2 rotte Telegram segnalate/);
  const failed = map([base('A', { self: true, ...channel({ api: { state: 'failed', at: ago(5) } }) })]);
  assert.equal(failed.nodes.at(-1)!.tone, 'danger');
});

test("F-130-T32: a peer's moved last-seen time is a packet to this base; a first read and an offline peer are not", () => {
  const heard = new Map<string, string>();
  const list = (b: string, c: string) => [
    base('NERV-01', { self: true, lastSeen: null }),
    base('NERV-02', { lastSeen: b }),
    base('NERV-03', { lastSeen: c, online: false }),
  ];
  assert.deepEqual(heartbeats(list(ago(30), ago(30)), heard), []);
  assert.deepEqual(heartbeats(list(ago(30), ago(30)), heard), []);
  assert.deepEqual(heartbeats(list(ago(5), ago(5)), heard), [
    { id: `NERV-02@${ago(5)}`, from: 'NERV-02', to: 'NERV-01' },
  ]);
});
