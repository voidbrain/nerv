// F-164-T58 (owner 2026-12-04: "a simple top down list of the order … the whole tasks view"; "dependencies arrows can
// be on the side? flow not needed since they are a list"): the List layout, pure part. One row per step in queue order,
// all the same width, top down; each dependency a line in a gutter beside the rows, one lane per arc where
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

  it('draws each dependency between shown rows as a line in the gutter, overlapping arcs in their own lanes, no flow', () => {
    const l = layoutList(nodes, EDGES, ORDER, 600);
    assert.deepEqual(
      l.edges.map((e) => [e.kind, e.from, e.to]),
      [
        ['dependency', 'beta:F-010-T01', 'alpha:F-001-T02'],
        ['dependency', 'alpha:F-001-T01', 'alpha:F-001-T03'],
      ],
    );
    // B-238 (owner 2026-12-06, "lines on right"): both lines run in the gutter right of the rows, each in its own lane
    const depth = (path: string) => Math.max(...[...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1])));
    const [a, b] = l.edges.map((e) => depth(e.path));
    const right = l.nodes[0]!.x + l.nodes[0]!.width;
    assert.ok(a! > right && b! > right);
    assert.notEqual(a, b, 'overlapping lines take different lanes');
    assert.ok(Math.max(a!, b!) <= l.width);
  });
});

// B-238 (owner 2026-12-06, with screenshots of the List view): lines drawn whole and joined right, in a gutter on the
// right of the cards; the cards fixed at the left whatever is shown. Each glitch has its test.
describe('B-238 the List layout lines', () => {
  const MANY = Array.from({ length: 12 }, (_, i) => `alpha:F-0${String(20 + i)}-T01`);
  const many = readWorkGraphAnswer({
    version: 1,
    nodes: MANY.map((id, i) => ({
      id,
      repo: 'alpha',
      parent: id.split(':')[1]!.slice(0, 5),
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      title:
        i === 3
          ? 'An invented title long enough to need more than one line in a row of this width, '.repeat(3)
          : 'Short',
    })),
    edges: [],
  }).nodes;
  const DEPS = [
    { from: MANY[0]!, to: MANY[1]!, crossRepo: false },
    { from: MANY[2]!, to: MANY[1]!, crossRepo: false },
    { from: MANY[0]!, to: MANY[9]!, crossRepo: false },
    { from: MANY[3]!, to: MANY[7]!, crossRepo: false },
    { from: MANY[8]!, to: MANY[4]!, crossRepo: false },
    { from: MANY[5]!, to: MANY[11]!, crossRepo: false },
  ];
  const l = layoutList(many, DEPS, MANY, 900);
  const at = new Map(l.nodes.map((p) => [p.node.id, p]));
  const points = (path: string) =>
    [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

  it('keeps the cards at one left edge and width whatever is shown and whatever the lines', () => {
    const few = layoutList(many.slice(0, 3), DEPS, MANY, 900);
    assert.equal(few.nodes[0]!.x, l.nodes[0]!.x);
    assert.equal(few.nodes[0]!.width, l.nodes[0]!.width);
    assert.equal(layoutList(many, [], MANY, 900).nodes[0]!.x, l.nodes[0]!.x);
    assert.ok(l.nodes[0]!.x <= 12, 'the cards start at the left');
  });

  it('gives a long title the room to show whole on its own line', () => {
    const long = at.get(MANY[3]!)!;
    const short = at.get(MANY[2]!)!;
    assert.ok(short.height >= 40, 'two lines: the top line, then the title');
    assert.ok(long.height > short.height);
  });

  it('runs the lines in a gutter right of the cards, never across a card', () => {
    const right = l.nodes[0]!.x + l.nodes[0]!.width;
    for (const e of l.edges) {
      const ps = points(e.path);
      const a = at.get(e.from)!;
      const b = at.get(e.to)!;
      if (Math.abs(a.rank - b.rank) === 1) continue;
      for (const p of ps) assert.ok(p.x >= right, `${e.from} -> ${e.to} stays right of the cards`);
    }
  });

  it('joins neighbouring cards with one short straight line, no loop', () => {
    for (const [from, to] of [
      [MANY[0]!, MANY[1]!],
      [MANY[2]!, MANY[1]!],
    ] as const) {
      const e = l.edges.find((x) => x.from === from && x.to === to)!;
      assert.doesNotMatch(e.path, /[CQ]/, 'no curve');
      const ps = points(e.path);
      assert.equal(ps.length, 2);
      assert.equal(ps[0]!.x, ps[1]!.x, 'straight down or up');
    }
  });

  it('draws each line whole from the source card edge to an arrowhead on the target card edge', () => {
    const onEdge = (p: { x: number; y: number }, c: { x: number; y: number; width: number; height: number }) =>
      (p.x >= c.x && p.x <= c.x + c.width && (p.y === c.y || p.y === c.y + c.height)) ||
      (p.y >= c.y && p.y <= c.y + c.height && (p.x === c.x || p.x === c.x + c.width));
    for (const e of l.edges) {
      const ps = points(e.path);
      assert.ok(onEdge(ps[0]!, at.get(e.from)!), `${e.from} -> ${e.to} starts on its card`);
      assert.deepEqual(ps[ps.length - 1], { x: e.tip.x, y: e.tip.y }, 'the line ends at the arrow tip');
      assert.ok(onEdge(e.tip, at.get(e.to)!), `${e.from} -> ${e.to} arrow on its card`);
      const b = at.get(e.to)!;
      const inward = { x: e.tip.x + e.tip.dx, y: e.tip.y + e.tip.dy };
      assert.ok(
        inward.x >= b.x && inward.x <= b.x + b.width && inward.y >= b.y && inward.y <= b.y + b.height,
        'the arrow points into its card',
      );
      for (let i = 1; i < ps.length; i++) {
        // straight runs only (corners are rounded with short quadratic turns whose ends line up)
        const [p, q] = [ps[i - 1]!, ps[i]!];
        assert.ok(Math.abs(p.x - q.x) < 0.01 || Math.abs(p.y - q.y) < 0.01 || /Q/.test(e.path));
      }
    }
  });
});

// B-397 (owner 2026-12-14, screenshot): lines whose first lane ran 8 px from the cards' edge read as extra stacked card
// borders. Each line's lane keeps clear of the edge, so it reads as a line out of the card.
describe('B-397 the List gutter lines stand apart from the cards', () => {
  const ids = Array.from({ length: 6 }, (_, i) => `alpha:F-0${String(40 + i)}-T01`);
  const six = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((id) => ({
      id,
      repo: 'alpha',
      parent: id.split(':')[1]!.slice(0, 5),
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
    })),
    edges: [],
  }).nodes;
  const deps = [
    { from: ids[0]!, to: ids[3]!, crossRepo: false },
    { from: ids[0]!, to: ids[4]!, crossRepo: false },
    { from: ids[1]!, to: ids[5]!, crossRepo: false },
  ];
  it('puts every lane at least 16 px right of the cards', () => {
    const l = layoutList(six, deps, ids, 900);
    const right = l.nodes[0]!.x + l.nodes[0]!.width;
    for (const e of l.edges) {
      const lane = Math.max(...[...e.path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1])));
      assert.ok(lane >= right + 16, `${e.from} -> ${e.to} runs ${lane - right} px from the cards`);
      assert.ok(lane <= l.width, 'inside the gutter');
    }
  });

  it('B-400: keeps every row at least minHeight tall, for 44 px buttons on a touch screen', () => {
    const l = layoutList(nodes, EDGES, ORDER, 600, 150, 80);
    assert.ok(l.nodes.every((p) => p.height >= 80));
    assert.ok(layoutList(nodes, EDGES, ORDER, 600, 150).nodes.every((p) => p.height < 80));
  });
});
