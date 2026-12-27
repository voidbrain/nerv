// B-284: the Now lane counts and shows open steps only. B-630: a closed step leaves Pinned by itself: NERV drops its pin
// where it reads the positions, so every view and every later save has the clean list. Neutral invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { LiveIndexGraphView } from '../src/live-index.ts';
import { Store } from '../src/store.ts';
import { showPositionsFromOrigin } from '../src/solution-order-job.ts';
import { nowLane } from '../src/workshop-areas.ts';
import { withoutClosedPins, type PositionsView } from '../src/workshop-positions.ts';
import { makeFakeCoordinator, writeSolutionHome } from './fixtures/solution-order.ts';

const base = { repo: 'alpha', title: 'Invented', area: 'core', pinned: true, status: 'planned' };

describe('B-284 Now counts open steps only', () => {
  it('leaves out a pinned step that is done (closed or verified)', () => {
    const lane = nowLane([
      { ...base, id: 'alpha:F-001-T01', placement: 1, state: 'done', status: 'closed' },
      { ...base, id: 'alpha:F-001-T02', placement: 2, state: 'done', status: 'verified' },
      { ...base, id: 'alpha:F-001-T03', placement: 3, state: 'available' },
    ]);
    assert.deepEqual(
      lane.map((n) => n.id),
      ['alpha:F-001-T03'],
    );
  });
});

describe('B-630 a closed step leaves Pinned by itself', () => {
  const step = (id: string, state = 'available', status = 'planned') => {
    const [repo, stepId] = id.split(':') as [string, string];
    return { id, repo, stepId, parent: stepId.slice(0, 5), kind: 'step', state, status };
  };
  const record = (id: string) => ({ id, repo: id.split(':')[0], recordId: id.split(':')[1], steps: 3, stepsDone: 1 });
  const nodes = [
    step('alpha:F-001-T01', 'done', 'closed'),
    step('alpha:F-001-T02'),
    step('alpha:F-001-T03', 'available', 'implemented'),
    step('beta:B-002-T01', 'done', 'verified'),
    step('beta:B-003-T01', 'available', 'implemented'),
  ];
  const records = ['alpha:F-001', 'beta:B-002', 'beta:B-003'].map(record);
  const graph = (over: object = {}) =>
    ({ state: 'ready', unknown: [], graph: { nodes, records }, ...over }) as unknown as LiveIndexGraphView;
  const view = (now: string[]) =>
    ({
      state: 'ready',
      positions: { now, areas: { 'alpha:core': ['alpha:F-001-T01'] }, queues: [['alpha:F-001-T02']] },
      positionsBase: 'a'.repeat(64),
      areaOrder: ['alpha:core'],
      areasBase: 'b'.repeat(64),
    }) as PositionsView;
  const pins = (now: string[], g = graph()) => {
    const v = withoutClosedPins(view(now), g);
    return v.state === 'ready' ? v.positions.now : v;
  };

  it('drops the closed pins, keeps the open ones in order, and the rest of the answer as it is', () => {
    const was = view(['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:B-002-T01']);
    assert.deepEqual(withoutClosedPins(was, graph()), {
      ...was,
      positions: { ...(was as Extract<PositionsView, { state: 'ready' }>).positions, now: ['alpha:F-001-T02'] },
    });
  });
  it('keeps an implemented step until it is verified', () => {
    assert.deepEqual(pins(['alpha:F-001-T03']), ['alpha:F-001-T03']);
  });
  it('keeps a whole record while a step of it is not closed, and drops it when none is left', () => {
    assert.deepEqual(pins(['alpha:F-001', 'beta:B-003', 'beta:B-002']), ['alpha:F-001', 'beta:B-003']);
  });
  it('drops a step closed so long ago that the index no longer sends it', () => {
    assert.deepEqual(pins(['alpha:F-001-T09', 'alpha:F-001-T02']), ['alpha:F-001-T02']);
  });
  it('drops nothing it cannot read: no index, a repository not read, a record the index does not name', () => {
    const all = ['alpha:F-001-T01', 'alpha:F-001-T09', 'gamma:F-004-T01'];
    assert.deepEqual(pins(all, { state: 'failed', reason: 'off' }), all);
    assert.deepEqual(pins(all, graph({ unknown: [{ repo: 'alpha', reason: 'not read' }] })), all);
    assert.deepEqual(pins(all), ['gamma:F-004-T01']);
  });
  it('passes on positions that were not read', () => {
    const failed: PositionsView = { state: 'failed', reason: 'no origin' };
    assert.deepEqual(withoutClosedPins(failed, graph()), failed);
  });
});

describe('B-630 the join: the coordinator file and the live index -> the Workshop, then the saved list', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  it('sends the pins without the closed one, on the base of the file as it is, so the next save writes it clean', async () => {
    const fake = makeFakeCoordinator();
    roots.push(fake.root);
    const git = (...args: string[]) => execFileSync('git', ['-C', fake.checkout, ...args], { encoding: 'utf8' });
    const file = { now: ['alpha:F-001-T01', 'alpha:F-001-T02'], areas: {} };
    writeFileSync(join(fake.checkout, 'docs/solution-positions.json'), JSON.stringify(file));
    git('add', '.');
    git('commit', '-qm', 'two pins');
    git('push', '-q', 'origin', 'main');
    const asIs = showPositionsFromOrigin({ checkout: fake.checkout });
    assert.deepEqual(asIs.state === 'ready' && asIs.positions.now, file.now);

    const store = new Store(':memory:', undefined, { home: writeSolutionHome(fake.root, fake.checkout) });
    store.liveIndexGraph = async () =>
      ({
        state: 'ready',
        unknown: [],
        graph: {
          nodes: [
            { id: 'alpha:F-001-T01', repo: 'alpha', parent: 'F-001', kind: 'step', state: 'done' },
            { id: 'alpha:F-001-T02', repo: 'alpha', parent: 'F-001', kind: 'step', state: 'available' },
          ],
          records: [{ id: 'alpha:F-001', repo: 'alpha', steps: 2 }],
        },
      }) as unknown as LiveIndexGraphView;
    try {
      const view = await store.liveIndexPositions();
      if (view.state !== 'ready') return assert.fail(JSON.stringify(view));
      assert.deepEqual(view.positions.now, ['alpha:F-001-T02']);
      assert.equal(view.positionsBase, asIs.state === 'ready' && asIs.positionsBase, 'the base is still the file’s');
      const saved = await store.proposePositions({ positions: view.positions, positionsBase: view.positionsBase });
      assert.equal(saved.ok, true, JSON.stringify(saved));
    } finally {
      store.close();
    }
  });
});
