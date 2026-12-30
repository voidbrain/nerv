// F-170-T04 (docs/decisions/forecast.md, "Baseline"; owner decision 3, 2026-12-07): a baseline is a saved copy of the
// forecast, by hand or on each committed reorder (one a day kept automatically), in NERV's SQLite; plan versus actual
// compares it with actual landings and hours per step, per repository and per goal. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  BaselineStore,
  baselineItems,
  parseBaseline,
  planVersusActual,
  type BaselineItem,
} from '../src/forecast-baseline.ts';
import type { Forecast } from '../src/forecast.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const item = (id: string, end: string, hours: number | null = 2, goal: string | null = null): BaselineItem => ({
  id,
  repo: id.split(':')[0]!,
  end,
  hours,
  goal,
});

const node = (id: string, over: Partial<WorkGraphNode> = {}) =>
  ({
    id,
    repo: id.split(':')[0]!,
    kind: 'step',
    state: 'available',
    closedOn: null,
    implementedOn: null,
    actualHours: null,
    ...over,
  }) as WorkGraphNode;

describe('F-170-T04 a baseline', () => {
  it('takes the reason and the items, and refuses anything else', () => {
    const items = [item('alpha:F-001-T01', '2030-01-08')];
    assert.deepEqual(parseBaseline({ reason: 'manual', items }), { reason: 'manual', items });
    for (const bad of [
      null,
      [],
      { reason: 'later', items },
      { reason: 'manual' },
      { reason: 'manual', items: [{ ...items[0], end: '8 Jan' }] },
      { reason: 'manual', items: [{ ...items[0], hours: -1 }] },
      { reason: 'manual', items: [{ ...items[0], id: '' }] },
      { reason: 'manual', items: [{ ...items[0], extra: 1 }] },
      { reason: 'manual', items: Array.from({ length: 3001 }, () => items[0]) },
      { reason: 'manual', items, extra: 1 },
    ])
      assert.throws(() => parseBaseline(bad), Error, JSON.stringify(bad));
  });

  it("is kept newest first; a reorder replaces that day's automatic one, a manual one never", () => {
    const store = new BaselineStore(new DatabaseSync(':memory:'));
    const items = [item('alpha:F-001-T01', '2030-01-08')];
    store.save({ reason: 'manual', items }, new Date('2030-01-07T09:00:00Z'));
    store.save({ reason: 'reorder', items }, new Date('2030-01-07T10:00:00Z'));
    const last = store.save({ reason: 'reorder', items }, new Date('2030-01-07T11:00:00Z'));
    assert.deepEqual(
      store.list().map((b) => [b.reason, b.saved, b.count]),
      [
        ['reorder', '2030-01-07T11:00:00.000Z', 1],
        ['manual', '2030-01-07T09:00:00.000Z', 1],
      ],
    );
    assert.deepEqual(store.get(last.id)?.items, items);
    assert.equal(store.get(999), null);
  });

  it("copies the forecast: each open step's landing and hours, and whether the goal holds it", () => {
    const f = {
      items: [
        { id: 'alpha:A', workEnd: new Date(2030, 0, 8, 12).getTime(), lane: 'agent' },
        { id: 'beta:B', workEnd: new Date(2030, 0, 9, 19, 15).getTime(), lane: 'owner' },
      ],
    } as unknown as Forecast;
    const nodes = [
      node('alpha:A', { remainingHours: 3 } as Partial<WorkGraphNode>),
      node('beta:B', { ownerKind: 'check', ownerHours: 0.25 } as Partial<WorkGraphNode>),
    ];
    assert.deepEqual(baselineItems(f, nodes, { target: 'alpha:F-001', openSteps: ['alpha:A'] } as never), [
      { id: 'alpha:A', repo: 'alpha', end: '2030-01-08', hours: 3, goal: 'alpha:F-001' },
      { id: 'beta:B', repo: 'beta', end: '2030-01-09', hours: 0.25, goal: null },
    ]);
  });

  it('compares with what landed: drift in days and actual hours, per step, repository and goal', () => {
    const baseline = {
      id: 1,
      saved: '2030-01-07T09:00:00.000Z',
      reason: 'manual' as const,
      count: 3,
      items: [
        item('alpha:A', '2030-01-08', 2, 'goal'),
        item('alpha:B', '2030-01-10', 4, 'goal'),
        item('beta:C', '2030-01-09', 1),
      ],
    };
    const nodes = [
      node('alpha:A', { state: 'done', closedOn: '2030-01-10', actualHours: 3 }),
      node('alpha:B', { state: 'done', implementedOn: '2030-01-09T15:00:00Z', actualHours: 4 }),
      node('beta:C'),
    ];
    const p = planVersusActual(baseline, nodes);
    assert.deepEqual(p.steps, [
      { id: 'alpha:A', planned: '2030-01-08', actual: '2030-01-10', driftDays: 2, plannedHours: 2, actualHours: 3 },
      { id: 'alpha:B', planned: '2030-01-10', actual: '2030-01-09', driftDays: -1, plannedHours: 4, actualHours: 4 },
      { id: 'beta:C', planned: '2030-01-09', actual: null, driftDays: null, plannedHours: 1, actualHours: null },
    ]);
    assert.deepEqual(p.byRepo, [
      { key: 'alpha', steps: 2, landed: 2, late: 1, plannedHours: 6, actualHours: 7, worstDays: 2 },
      { key: 'beta', steps: 1, landed: 0, late: 0, plannedHours: 1, actualHours: 0, worstDays: null },
    ]);
    assert.deepEqual(p.byGoal, [
      { key: 'goal', steps: 2, landed: 2, late: 1, plannedHours: 6, actualHours: 7, worstDays: 2 },
      { key: '', steps: 1, landed: 0, late: 0, plannedHours: 1, actualHours: 0, worstDays: null },
    ]);
  });
});

describe('F-170-T04 the baselines route', () => {
  it('saves, lists newest first and reads one; refuses a bad baseline', async () => {
    const store = new Store(':memory:');
    const token = 'b'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(origin + path, {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    try {
      const items = [item('alpha:F-001-T01', '2030-01-08')];
      const saved = await call('POST', '/api/live-index/baselines', { reason: 'manual', items });
      assert.equal(saved.status, 200);
      const id = (saved.json.baseline as { id: number }).id;
      const list = await call('GET', '/api/live-index/baselines');
      assert.deepEqual(
        (list.json.baselines as { id: number; count: number }[]).map((b) => [b.id, b.count]),
        [[id, 1]],
      );
      const one = await call('GET', `/api/live-index/baselines?id=${id}`);
      assert.deepEqual((one.json.baseline as { items: unknown }).items, items);
      assert.equal((await call('POST', '/api/live-index/baselines', { reason: 'x', items })).status, 400);
      assert.equal((await call('GET', '/api/live-index/baselines?id=abc')).status, 400);
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
