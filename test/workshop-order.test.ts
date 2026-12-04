import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import {
  draftConflicts,
  itemPrerequisites,
  keepPrerequisites,
  movedItem,
  placedIds,
  rankNodes,
  unrankedRecords,
  reapplyDraft,
  type RankInput,
} from '../src/workshop-order.ts';
import { layoutSituationTree } from '../web/src/work-graph-layout.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

// Neutral invented graph: alpha:F-001 (two steps, T02 needs T01), alpha:F-002 needs beta:F-010's step,
// beta:F-010 is listed last, gamma:F-020 is not in the order at all.
const n = (id: string, dependsOn: string[] = [], state = 'available'): RankInput => ({
  id,
  repo: id.slice(0, id.indexOf(':')),
  parent: id.replace(/-T\d+$/, ''),
  state,
  dependsOn,
});
const NODES: RankInput[] = [
  n('alpha:F-001-T02', ['alpha:F-001-T01']),
  n('alpha:F-001-T01'),
  n('alpha:F-002-T01', ['beta:F-010-T01']),
  n('beta:F-010-T01'),
  n('gamma:F-020-T01'),
];
const ORDER = ['alpha:F-001', 'alpha:F-002', 'beta:F-010'];

describe('F-164 one order for every view', () => {
  // Owner 2026-12-03 (coordinator:F-035, option B) changed rule 1: the order's items come first, then work the order does
  // not list, by its area's place in the solution's area order (untagged last). Expectation changed deliberately.
  it('ranks the order first, then unranked records, steps in dependency order, prerequisites pulled ahead', () => {
    const ranked = rankNodes(NODES, ORDER);
    assert.deepEqual(
      ranked.map((r) => r.id),
      ['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:F-010-T01', 'alpha:F-002-T01', 'gamma:F-020-T01'],
    );
    assert.deepEqual(
      ranked.map((r) => r.rank),
      [1, 2, 3, 4, 5],
    );
    assert.equal(ranked[4]!.item, null);
    assert.equal(ranked[2]!.item, 'beta:F-010');
  });

  it('unranked work follows the solution area order, untagged last, then repository and ID', () => {
    const nodes: RankInput[] = [
      { ...n('zeta:F-030-T01'), areaRank: null },
      { ...n('delta:F-040-T01'), areaRank: 2 },
      { ...n('gamma:F-020-T01'), areaRank: 1 },
      { ...n('beta:F-050-T01'), areaRank: 2 },
      n('alpha:F-001-T01'),
    ];
    assert.deepEqual(
      rankNodes(nodes, ['alpha:F-001']).map((r) => r.id),
      ['alpha:F-001-T01', 'gamma:F-020-T01', 'beta:F-050-T01', 'delta:F-040-T01', 'zeta:F-030-T01'],
    );
  });

  it('a done prerequisite is not pulled ahead', () => {
    const nodes = NODES.map((x) => (x.id === 'beta:F-010-T01' ? { ...x, state: 'done' } : x));
    assert.deepEqual(
      rankNodes(nodes, ORDER)
        .map((r) => r.id)
        .slice(-3, -1), // unranked gamma now comes last (owner 2026-12-03, coordinator:F-035 option B)
      ['alpha:F-002-T01', 'beta:F-010-T01'],
    );
  });

  it('moving an item ahead of its prerequisite moves the prerequisite ahead too, and says why', () => {
    const deps = itemPrerequisites(NODES, ORDER);
    const prev = ['alpha:F-001', 'beta:F-010', 'alpha:F-002'];
    const next = ['alpha:F-002', 'alpha:F-001', 'beta:F-010'];
    assert.equal(movedItem(prev, next), 'alpha:F-002');
    assert.deepEqual(keepPrerequisites(prev, next, 'alpha:F-002', deps), {
      order: ['beta:F-010', 'alpha:F-002', 'alpha:F-001'],
      moved: [{ ref: 'beta:F-010', because: 'alpha:F-002' }],
    });
  });

  it('moving a prerequisite after what needs it moves the dependent after it', () => {
    const deps = itemPrerequisites(NODES, ORDER);
    const prev = ['beta:F-010', 'alpha:F-002', 'alpha:F-001'];
    const next = ['alpha:F-002', 'alpha:F-001', 'beta:F-010'];
    assert.equal(movedItem(prev, next), 'beta:F-010');
    assert.deepEqual(keepPrerequisites(prev, next, 'beta:F-010', deps), {
      order: ['alpha:F-001', 'beta:F-010', 'alpha:F-002'],
      moved: [{ ref: 'alpha:F-002', because: 'beta:F-010' }],
    });
  });

  it('a draft made on another base conflicts, and re-applying keeps its order and the new items', () => {
    assert.equal(draftConflicts({ base: 'a'.repeat(64) }, 'b'.repeat(64)), true);
    assert.equal(draftConflicts({ base: 'a'.repeat(64) }, 'a'.repeat(64)), false);
    assert.deepEqual(reapplyDraft(['x:F-003', 'x:F-001', 'x:F-002'], ['x:F-001', 'x:F-004', 'x:F-003']), [
      'x:F-003',
      'x:F-001',
      'x:F-004',
    ]);
  });

  it('the graph is laid out by queue order: rank 1 first, then left to right and down', () => {
    const full = (id: string, dependsOn: string[] = []): WorkGraphNode =>
      ({
        ...n(id, dependsOn),
        stepId: id,
        kind: 'step',
        title: id,
        lane: 'core',
        onCriticalPath: false,
      }) as unknown as WorkGraphNode;
    const nodes = NODES.map((x) => full(x.id, x.dependsOn));
    const edges = [
      { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', kind: 'dependsOn' },
      { from: 'beta:F-010-T01', to: 'alpha:F-002-T01', kind: 'dependsOn' },
    ] as never;
    const order = rankNodes(NODES, ORDER).map((r) => r.id);
    // F-164-T28 changed the requirement (owner 2026-12-03, "Flow a Where a"): rows by dependency depth, the queue order
    // inside each row, and flow lines next to next in the queue beside the dependency lines.
    const wide = layoutSituationTree(nodes, edges, order, 3);
    const at = (id: string) => wide.nodes.find((p) => p.node.id === id)!;
    const startable = order.filter((id) => !['alpha:F-001-T02', 'alpha:F-002-T01'].includes(id));
    assert.deepEqual(
      wide.nodes.filter((p) => p.y === at(startable[0]!).y).map((p) => p.node.id),
      startable,
    );
    assert.ok(at('alpha:F-001-T02').y > at('alpha:F-001-T01').y);
    assert.ok(at('alpha:F-002-T01').y > at('beta:F-010-T01').y);
    assert.equal(wide.edges.filter((e) => e.kind === 'dependency').length, 2);
    assert.deepEqual(
      wide.edges.filter((e) => e.kind === 'flow').map((e) => [e.from, e.to]),
      order.slice(1).map((id, i) => [order[i], id]),
    );
    const phone = layoutSituationTree(nodes, edges, order, 1);
    assert.equal(new Set(phone.nodes.map((p) => p.x)).size, 1);
  });
});

describe('F-164 the join: order draft through the HTTP API into SQLite', () => {
  it('saves, reads back, refuses a malformed draft, and drops', async () => {
    const store = new Store(':memory:');
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const call = async (method: string, body?: unknown) => {
      const res = await fetch(origin + '/api/live-index/order/draft', {
        method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, data: (await res.json()) as { draft?: unknown; error?: string } };
    };
    try {
      assert.deepEqual((await call('GET')).data, { draft: null });
      const draft = {
        refs: ['beta:F-010', 'alpha:F-002', 'alpha:F-001'],
        base: 'c'.repeat(64),
        moved: [{ ref: 'beta:F-010', because: 'alpha:F-002' }],
      };
      const saved = await call('PUT', draft);
      assert.equal(saved.status, 200);
      const read = (await call('GET')).data.draft as Record<string, unknown>;
      assert.deepEqual(read.refs, draft.refs);
      assert.deepEqual(read.moved, draft.moved);
      assert.equal(read.base, draft.base);
      assert.equal(typeof read.updated, 'string');
      const bad = await call('PUT', {
        refs: ['alpha:F-001'],
        base: 'c'.repeat(64),
        moved: [{ ref: 'x:F-9', because: 'y' }],
      });
      assert.equal(bad.status, 400);
      const twice = await call('PUT', { refs: ['alpha:F-001', 'alpha:F-001'], base: 'c'.repeat(64) });
      assert.equal(twice.status, 400);
      assert.deepEqual((await call('DELETE')).data, { draft: null });
      assert.deepEqual((await call('GET')).data, { draft: null });
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
    }
  });
});

// B-205: the live index's work_graph gives a step's record without its repository (parent "F-001", repo "alpha"),
// while the order names records with it ("alpha:F-001"); the order must still place those steps.
describe('B-205 the order places steps whose parent carries no repository', () => {
  const live = (node: RankInput): RankInput => ({
    ...node,
    parent: node.parent?.slice(node.parent.indexOf(':') + 1) ?? null,
  });
  it('ranks the live shape by the order, not by ID', () => {
    assert.deepEqual(
      rankNodes(NODES.map(live), ['gamma:F-020', 'beta:F-010', 'alpha:F-001']).map((r) => r.id),
      ['gamma:F-020-T01', 'beta:F-010-T01', 'alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-002-T01'],
    );
  });
  it('lists only records the order does not place, named with their repository', () => {
    assert.deepEqual(
      unrankedRecords(NODES.map(live), ORDER).map((r) => r.ref),
      ['gamma:F-020'],
    );
  });
});

it('B-209: the views number by the coordinator placement; with none served, the old order stays', () => {
  const node = (id: string, placement: number | null) => ({ id, placement, state: 'available' });
  assert.deepEqual(placedIds([node('a:F-001', 3), node('a:F-002', 1), node('b:F-003', 2)]), [
    'a:F-002',
    'b:F-003',
    'a:F-001',
  ]);
  assert.equal(placedIds([node('a:F-001', null), node('a:F-002', null)]), null);
});

it('B-209: finished steps come last, so the open steps are numbered without gaps', () => {
  const node = (id: string, placement: number, state = 'available') => ({ id, placement, state });
  assert.deepEqual(placedIds([node('a:F-001', 1), node('a:F-002', 2, 'done'), node('a:F-003', 3)]), [
    'a:F-001',
    'a:F-003',
    'a:F-002',
  ]);
});
