// F-164-T29: the Workshop graph's other layouts, pure parts. Matrix: rows by area or project, columns by state or the
// Kanban preset (owner 2026-12-04, "ok": In PR is a step whose task names an open PR, In progress a step with a
// running NERV coding job, Planned every other open step, Done done), flow and dependency lines as in the tree.
// Treemap: rectangles per project, area and record, each step's area sized by its hours left. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';
import { kanbanColumn, layoutMatrix, layoutTreemap } from '../web/src/work-graph-layout.ts';

const node = (id: string, extra: Record<string, unknown> = {}): WorkGraphNode =>
  readWorkGraphAnswer({
    version: 1,
    nodes: [
      {
        id,
        repo: id.split(':')[0],
        parent: id.split(':')[1]!.slice(0, 5),
        state: 'available',
        areas: ['core'],
        remainingHours: 2,
        ...extra,
        // The index sends the first tag as the area, as coordinator:F-035-T02 does.
        area: ((extra.areas as string[] | undefined) ?? ['core'])[0],
      },
    ],
    edges: [],
  }).nodes[0]!;

const A1 = node('alpha:F-001-T01');
const A2 = node('alpha:F-001-T02', { state: 'locked', prs: [{ number: 4, state: 'open', ci: 'pending' }] });
const A3 = node('alpha:F-002-T01', { state: 'done', areas: ['docs'], prs: [{ number: 3, state: 'merged', ci: null }] });
const B1 = node('beta:F-010-T01', { state: 'locked', remainingHours: 4 });
const NODES = [A1, A2, A3, B1];
const ORDER = ['alpha:F-001-T01', 'beta:F-010-T01', 'alpha:F-001-T02', 'alpha:F-002-T01'];
const EDGES = [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }];
const RUNNING = new Set(['beta:F-010-T01']);

describe('F-164-T29 matrix', () => {
  it('reads the PRs a node lists; an older index sends none', () => {
    assert.deepEqual(A2.prs, [{ number: 4, state: 'open', ci: 'pending' }]);
    assert.deepEqual(A1.prs, []);
  });

  it('sorts a step into the Kanban preset: done, then a running job, then an open PR, else planned', () => {
    assert.equal(kanbanColumn(A1, RUNNING), 'planned');
    assert.equal(kanbanColumn(A2, RUNNING), 'pr');
    assert.equal(kanbanColumn(A3, RUNNING), 'done');
    assert.equal(kanbanColumn(B1, RUNNING), 'progress');
    assert.equal(kanbanColumn({ ...A2, id: 'beta:F-010-T01' }, RUNNING), 'progress');
  });

  it('lays rows by area in queue order and every Kanban column, cards of a cell stacked in queue order', () => {
    const m = layoutMatrix(NODES, EDGES, ORDER, 'area', 'kanban', RUNNING);
    const heads = (kind: string) => m.heads.filter((h) => h.kind === kind).map((h) => h.key);
    assert.deepEqual(heads('row'), ['alpha:core', 'beta:core', 'alpha:docs']);
    // F-164-T59 added the To verify column (deliberate).
    assert.deepEqual(heads('col'), ['planned', 'progress', 'pr', 'verify', 'done']);
    const at = (id: string) => m.nodes.find((p) => p.node.id === id)!;
    const col = (key: string) => m.heads.find((h) => h.kind === 'col' && h.key === key)!;
    const row = (key: string) => m.heads.find((h) => h.kind === 'row' && h.key === key)!;
    for (const [id, c, r] of [
      ['alpha:F-001-T01', 'planned', 'alpha:core'],
      ['alpha:F-001-T02', 'pr', 'alpha:core'],
      ['beta:F-010-T01', 'progress', 'beta:core'],
      ['alpha:F-002-T01', 'done', 'alpha:docs'],
    ] as const) {
      assert.equal(at(id).x, col(c).x, id);
      assert.ok(at(id).y >= row(r).y && at(id).y + at(id).height <= row(r).y + row(r).height, id);
    }
    // Ranks stay the queue's; both kinds of line are drawn.
    assert.deepEqual(
      ORDER.map((id) => at(id).rank),
      [1, 2, 3, 4],
    );
    assert.deepEqual([...new Set(m.edges.map((e) => e.kind))].sort(), ['dependency', 'flow']);
  });

  it('stacks two cards of one cell; rows by project and columns by state', () => {
    const m = layoutMatrix(NODES, EDGES, ORDER, 'project', 'state', RUNNING);
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'row').map((h) => h.key),
      ['alpha', 'beta'],
    );
    assert.deepEqual(
      m.heads.filter((h) => h.kind === 'col').map((h) => h.key),
      ['available', 'locked', 'blocked', 'done'],
    );
    const two = layoutMatrix([A1, { ...A2, state: 'available' as const }], [], ORDER, 'area', 'state', RUNNING);
    const [p, q] = two.nodes;
    assert.equal(p!.x, q!.x);
    assert.ok(q!.y >= p!.y + p!.height);
  });
});

describe('F-164-T29 treemap', () => {
  it('nests projects, areas and records, each step sized by its hours left, inside the canvas, with no lines', () => {
    const t = layoutTreemap([A1, A2, B1], 800, 400);
    assert.deepEqual(t.edges, []);
    assert.deepEqual(t.heads.map((h) => `${h.kind} ${h.key}`).sort(), [
      'area alpha:core',
      'area beta:core',
      'project alpha',
      'project beta',
      'record alpha:F-001',
      'record beta:F-010',
    ]);
    for (const p of t.nodes) {
      assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.width <= 800 + 0.01 && p.y + p.height <= 400 + 0.01, p.node.id);
      assert.ok(p.width > 0 && p.height > 0, p.node.id);
    }
    const area = (id: string) => {
      const p = t.nodes.find((n) => n.node.id === id)!;
      return p.width * p.height;
    };
    // beta's 4 h against alpha's 2 h + 2 h: the same space; inside alpha:F-001 the two 2 h steps share it evenly.
    assert.ok(Math.abs(area('beta:F-010-T01') - (area('alpha:F-001-T01') + area('alpha:F-001-T02'))) < 2000);
    assert.ok(Math.abs(area('alpha:F-001-T01') - area('alpha:F-001-T02')) < 1);
    assert.deepEqual(layoutTreemap([], 800, 400).nodes, []);
  });
});
