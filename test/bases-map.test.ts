// F-130-T32: the Kaji line map's model, as the old dashboard's (live.js applyBases, dashboard.js initMap and
// telegramRoutes). Neutral invented bases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basesMap, contours, heartbeats, mapLabel, projection } from '../src/bases-map.ts';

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

test('routes run to the main base and a mesh line joins each pair of peers in their reported state', () => {
  const m = basesMap(
    [
      base('NERV-01', { self: true, main: true }),
      base('NERV-02', { reachable: ['NERV-03'] }),
      base('NERV-03', { reachable: ['NERV-02'], health: { state: 'degraded', reasons: ['disk'] } }),
      base('NERV-04', { online: false }),
      base('NERV-05', { status: 'revoked' }),
    ],
    NOW,
  );
  assert.deepEqual(
    m.bases.map((b) => [b.id, b.status, b.self, b.main]),
    [
      ['NERV-01', 'online', true, true],
      ['NERV-02', 'online', false, false],
      ['NERV-03', 'standby', false, false],
      ['NERV-04', 'offline', false, false],
    ],
  );
  assert.deepEqual(m.links, [
    { from: 'NERV-02', to: 'NERV-01', kind: 'route' },
    { from: 'NERV-03', to: 'NERV-01', kind: 'route' },
    { from: 'NERV-04', to: 'NERV-01', kind: 'route' },
    { from: 'NERV-02', to: 'NERV-03', kind: 'mesh', mesh: 'ok' },
    { from: 'NERV-02', to: 'NERV-04', kind: 'mesh', mesh: 'unreported' },
    { from: 'NERV-03', to: 'NERV-04', kind: 'mesh', mesh: 'unreported' },
  ]);
  const oneWay = basesMap(
    [base('A', { main: true, self: true }), base('B', { reachable: ['C'] }), base('C', { reachable: [] })],
    NOW,
  );
  assert.equal(oneWay.links.at(-1)!.mesh, 'warn');
});

test('without a main base every pair is a route; with no enrolled base this machine stands alone', () => {
  assert.deepEqual(
    basesMap([base('A', { self: true }), base('B'), base('C')], NOW).links.map((l) => `${l.from}-${l.to}:${l.kind}`),
    ['A-B:route', 'A-C:route', 'B-C:route'],
  );
  const alone = basesMap([base('X', { status: 'revoked' })], NOW);
  assert.equal(alone.bases.length, 1);
  assert.equal(alone.bases[0]!.self, true);
  assert.deepEqual(alone.links, []);
});

test('each base is placed from its ID: the same spot on every read, this base at the centre', () => {
  const list = [base('NERV-01', { self: true }), base('NERV-02'), base('NERV-03')];
  const a = basesMap(list, NOW).bases,
    b = basesMap(structuredClone(list), NOW).bases;
  assert.deepEqual(a, b);
  assert.deepEqual([a[0]!.lat, a[0]!.lon], [35.236, 138.985]);
  assert.notDeepEqual([a[1]!.lat, a[1]!.lon], [a[2]!.lat, a[2]!.lon]);
  const at = projection(a, 540, 250);
  for (const p of a) {
    const [x, y] = at(p.lon, p.lat);
    assert.ok(x >= 0 && x <= 540 && y >= 0 && y <= 250, `${p.id} inside the canvas`);
  }
});

test("Midori's route lines start at the bases its routes go through; its state is the freshest report", () => {
  const channel = (over: Record<string, unknown>) => ({ channelFresh: true, channel: { mode: 'local', ...over } });
  const m = basesMap(
    [
      base('NERV-01', {
        self: true,
        main: true,
        ...channel({ api: { state: 'responding', at: ago(20) } }),
      }),
      base('NERV-02', channel({ mode: 'via-main', destination: 'NERV-01' })),
      base('NERV-03', { channelFresh: false, channel: { mode: 'local' } }),
    ],
    NOW,
  );
  assert.deepEqual(m.midori, { status: 'responding', origins: ['NERV-01'], routes: 2 });
  assert.match(mapLabel(m, 'en'), /3 bases, 2 reported Telegram routes/);
  assert.match(mapLabel(m, 'it'), /3 basi, 2 rotte Telegram segnalate/);
  const failed = basesMap([base('A', { self: true, ...channel({ api: { state: 'failed', at: ago(5) } }) })], NOW);
  assert.equal(failed.midori.status, 'failed');
});

test("a peer's moved last-seen time is a heartbeat to this base; the first read and an offline peer are not", () => {
  const heard = new Map<string, string>();
  const list = (b: string, c: string) => [
    base('NERV-01', { self: true, lastSeen: null }),
    base('NERV-02', { lastSeen: b }),
    base('NERV-03', { lastSeen: c, online: false }),
  ];
  assert.deepEqual(heartbeats(list(ago(30), ago(30)), heard), []);
  assert.deepEqual(heartbeats(list(ago(30), ago(30)), heard), []);
  assert.deepEqual(heartbeats(list(ago(5), ago(5)), heard), [{ from: 'NERV-02', to: 'NERV-01' }]);
});

test('the terrain has contour levels with segments inside the canvas', () => {
  const levels = contours(200, 100);
  assert.ok(levels.length > 10);
  const all = levels.flat();
  assert.ok(all.length > 0 && all.length % 4 === 0);
  assert.ok(all.every((v) => v >= 0 && v <= 203));
});
