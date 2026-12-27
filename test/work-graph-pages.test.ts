// F-205-T01, F-205-T02 (owner 2026-12-11 and 2026-12-27): the Workshop draws the pages of 50 steps around what is on
// screen, never ten or all; a folded area is one card that counts its steps. Invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkGraphNode } from '../src/live-index.ts';
import { drawnCards, drawnSteps, foldAreas, windowLine } from '../web/src/work-graph-pages.ts';

const node = (id: string, area = 'core') =>
  ({
    id: `alpha:${id}`,
    repo: 'alpha',
    stepId: id,
    area,
    title: id,
    state: 'available',
    remainingHours: 2,
  }) as WorkGraphNode;
/** Cards 100 px high under each other, ten px apart. */
const column = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ node: node(`s${i + 1}`), x: 0, y: i * 110, width: 200, height: 100 }));
const at = (y: number, height = 900) => ({ x: 0, y, width: 200, height });

describe('drawnCards', () => {
  it('draws the first 50 at the start, and the pages around what is seen further down', () => {
    const cards = column(1645);
    const first = drawnCards(cards, at(0), true);
    assert.deepEqual([first.from, first.to, first.cards.length], [1, 50, 50]);
    const between = drawnCards(cards, at(48 * 110), true);
    assert.deepEqual([between.from, between.to], [1, 100], 'the next page is there before the end of this one');
    const middle = drawnCards(cards, at(820 * 110), true);
    assert.deepEqual([middle.from, middle.to, middle.cards.length], [801, 850, 50]);
    const end = drawnCards(cards, at(1640 * 110), true);
    assert.deepEqual([end.from, end.to], [1601, 1645]);
  });
  it('draws the first page before anything was measured, and keeps the focused step drawn', () => {
    const cards = column(200);
    assert.equal(drawnCards(cards, { x: 0, y: 0, width: 0, height: 0 }, true).to, 50);
    const kept = drawnCards(cards, at(0), true, ['', 'alpha:s180']);
    assert.deepEqual([kept.cards.length, kept.to], [51, 50]);
    assert.equal(kept.cards.at(-1)!.node.id, 'alpha:s180');
  });
  it('draws only what is on screen where the cards do not stand in queue order', () => {
    const cards = [...column(60), ...column(60).map((c) => ({ ...c, x: 1000 }))];
    assert.equal(drawnCards(cards, at(0), false).cards.length, 9);
  });
  it('is empty without cards', () => {
    assert.deepEqual(drawnCards([], at(0), true), { cards: [], from: 0, to: 0 });
  });
});

describe('foldAreas', () => {
  const nodes = [node('a', 'core'), node('b', 'web'), node('c', 'core'), node('d', 'docs')];
  const edges = [
    { from: 'alpha:a', to: 'alpha:c', crossRepo: false },
    { from: 'alpha:a', to: 'alpha:b', crossRepo: false },
    { from: 'alpha:c', to: 'alpha:b', crossRepo: false, bridged: true as const },
    { from: 'alpha:d', to: 'alpha:b', crossRepo: false },
  ];
  const title = (ref: string) => `Area ${ref}`;
  it('puts one card at the first step of a folded area, with every step counted in it', () => {
    const f = foldAreas(nodes, edges, new Set(['alpha:core']), title);
    assert.deepEqual(
      f.nodes.map((n) => n.title),
      ['Area alpha:core', 'b', 'd'],
    );
    const head = f.nodes[0]!;
    assert.deepEqual(
      f.heads.get(head.id)!.map((n) => n.id),
      ['alpha:a', 'alpha:c'],
    );
    assert.deepEqual(f.edges, [
      { from: head.id, to: 'alpha:b', crossRepo: false },
      { from: 'alpha:d', to: 'alpha:b', crossRepo: false },
    ]);
  });
  it('changes nothing with no folded area', () => {
    const f = foldAreas(nodes, edges, new Set(), title);
    assert.deepEqual([f.nodes, f.edges, f.heads.size], [nodes, edges, 0]);
  });
});

describe('the line that says which steps are drawn', () => {
  const words = { range: '{from}-{to} of {total}', some: '{n} of {total}', folded: '{n} folded' };
  const placed = [node('a'), node('head'), node('c'), node('d')].map((n, i) => ({
    ...column(4)[i]!,
    rank: i + 1,
    node: n,
  }));
  const heads = new Map([['alpha:head', []]]);
  it('counts the steps drawn, never a folded area as one, and says how many are folded', () => {
    const part = drawnSteps({ cards: placed.slice(1), from: 2, to: 4 }, placed, heads);
    assert.deepEqual(part, { from: 2, to: 3, n: 2, total: 3 });
    assert.equal(windowLine(words, part, 10), '2-3 of 3 · 7 folded');
    assert.equal(windowLine(words, { from: 1, to: 50, n: 50, total: 1645 }, 1645), '1-50 of 1645');
  });
  it('says only what is folded when every group is, and how many where they stand in no order', () => {
    assert.equal(windowLine(words, { from: 1, to: 0, n: 0, total: 0 }, 1700), '1700 folded');
    assert.equal(windowLine(words, { n: 12, total: 40 }, 45), '12 of 40 · 5 folded');
    // Only heads on screen, though some steps are open.
    assert.equal(windowLine(words, { from: 4, to: 3, n: 0, total: 40 }, 45), '0 of 40 · 5 folded');
  });
});
