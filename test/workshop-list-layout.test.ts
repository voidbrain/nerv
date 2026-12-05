// F-164-T58 (owner 2026-12-04: "a simple top down list of the order … the whole tasks view"; "dependencies arrows can
// be on the side? flow not needed since they are a list"): the List layout, pure part. One row per step in queue order,
// all the same width and height, top down; each dependency an arc in a gutter beside the rows, one lane per arc where
// arcs overlap, like a git graph; no flow lines. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { layoutList } from '../web/src/work-graph-layout.ts';

const { nodes } = readWorkGraphAnswer({
  version: 1,
  nodes: ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03', 'beta:F-010-T01'].map((id) => ({
    id,
    repo: id.split(':')[0],
    parent: id.split(':')[1]!.slice(0, 5),
    state: 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: 1,
  })),
  edges: [],
});
const ORDER = ['beta:F-010-T01', 'alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'];
const EDGES = [
  { from: 'beta:F-010-T01', to: 'alpha:F-001-T02', crossRepo: true },
  { from: 'alpha:F-001-T01', to: 'alpha:F-001-T03', crossRepo: false },
  { from: 'alpha:F-001-T01', to: 'gamma:F-099-T01', crossRepo: true },
];

describe('F-164-T58 the List layout', () => {
  it('puts one row per step in queue order, top down, same left edge, width and height', () => {
    const l = layoutList(nodes, EDGES, ORDER, 600);
    assert.deepEqual(
      l.nodes.map((p) => [p.node.id, p.rank]),
      ORDER.map((id, i) => [id, i + 1]),
    );
    assert.equal(new Set(l.nodes.map((p) => p.x)).size, 1);
    assert.equal(new Set(l.nodes.map((p) => p.width)).size, 1);
    assert.equal(new Set(l.nodes.map((p) => p.height)).size, 1);
    l.nodes.slice(1).forEach((p, i) => assert.ok(p.y >= l.nodes[i]!.y + l.nodes[i]!.height));
    assert.ok(l.nodes[0]!.x + l.nodes[0]!.width <= l.width);
    assert.deepEqual(layoutList([], [], [], 600).nodes, []);
  });

  it('draws each dependency between shown rows as an arc in the gutter, overlapping arcs in their own lanes, no flow', () => {
    const l = layoutList(nodes, EDGES, ORDER, 600);
    assert.deepEqual(
      l.edges.map((e) => [e.kind, e.from, e.to]),
      [
        ['dependency', 'beta:F-010-T01', 'alpha:F-001-T02'],
        ['dependency', 'alpha:F-001-T01', 'alpha:F-001-T03'],
      ],
    );
    // both arcs start and end at the rows' left edge, and bow into the gutter, each to its own depth
    const depth = (path: string) => Math.min(...[...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1])));
    const [a, b] = l.edges.map((e) => depth(e.path));
    assert.ok(a! < l.nodes[0]!.x && b! < l.nodes[0]!.x);
    assert.notEqual(a, b, 'overlapping arcs take different lanes');
    assert.ok(Math.min(a!, b!) >= 0);
  });
});
