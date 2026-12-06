// F-164-T41 (owner 2026-12-04: "move up (left in matrix) / down buttons to cards to prioritize", "it's not a move but
// a 'save' or after 15 mins"): a card's Move earlier / Move later moves its step one place inside its area, or inside
// Now when it is pinned; Pin to Now adds it to the end of Now and Unpin takes it out (its place in its area is kept,
// as the drag does); the views' numbers follow the draft at once: each area's steps keep the places the area holds in
// the order, refilled in the draft's order, and the Now pins come first. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderAfterPositions, positionsAfterMove, positionsAfterPin } from '../src/workshop-positions.ts';

const node = (id: string, area: string, state = 'available') => ({ id, repo: id.split(':')[0]!, area, state });
const nodes = [
  node('alpha:F-001-T01', 'core'),
  node('alpha:F-001-T02', 'core'),
  node('alpha:F-001-T03', 'core'),
  node('alpha:F-001-T04', 'core', 'done'),
  node('alpha:F-002-T01', 'docs'),
];
const empty = { now: [], areas: {} };

describe('F-164-T41 move a card one place', () => {
  it('inside its area: earlier and later, from the area order (positioned, then by ID)', () => {
    assert.deepEqual(positionsAfterMove(empty, nodes, 'alpha:F-001-T02', 1), {
      now: [],
      areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T03', 'alpha:F-001-T02'] },
    });
    const placed = { now: [], areas: { 'alpha:core': ['alpha:F-001-T03'] } };
    assert.deepEqual(positionsAfterMove(placed, nodes, 'alpha:F-001-T01', -1), {
      now: [],
      areas: { 'alpha:core': ['alpha:F-001-T01', 'alpha:F-001-T03', 'alpha:F-001-T02'] },
    });
  });

  it('inside Now when pinned; nothing at either end or for a done or unknown step', () => {
    const pinned = { now: ['alpha:F-002-T01', 'alpha:F-001-T02'], areas: {} };
    assert.deepEqual(positionsAfterMove(pinned, nodes, 'alpha:F-001-T02', -1), {
      now: ['alpha:F-001-T02', 'alpha:F-002-T01'],
      areas: {},
    });
    assert.equal(positionsAfterMove(pinned, nodes, 'alpha:F-001-T02', 1), null);
    assert.equal(positionsAfterMove(empty, nodes, 'alpha:F-001-T01', -1), null);
    assert.equal(positionsAfterMove(empty, nodes, 'alpha:F-002-T01', 1), null);
    assert.equal(positionsAfterMove(empty, nodes, 'alpha:F-001-T04', -1), null);
    assert.equal(positionsAfterMove(empty, nodes, 'alpha:F-009-T01', -1), null);
  });

  it('Pin to Now adds to the end of Now, Unpin takes it out; its area place stays', () => {
    const placed = { now: ['alpha:F-002-T01'], areas: { 'alpha:core': ['alpha:F-001-T02', 'alpha:F-001-T01'] } };
    const pinned = positionsAfterPin(placed, 'alpha:F-001-T01', true);
    assert.deepEqual(pinned, { now: ['alpha:F-002-T01', 'alpha:F-001-T01'], areas: placed.areas });
    assert.deepEqual(positionsAfterPin(pinned, 'alpha:F-001-T01', false), placed);
    assert.equal(positionsAfterPin(pinned, 'alpha:F-001-T01', true), pinned);
  });

  it('the numbers follow the draft: Now first, each area refilled in the places it holds', () => {
    const order = ['alpha:F-001-T01', 'alpha:F-002-T01', 'alpha:F-001-T02', 'alpha:F-001-T03', 'alpha:F-001-T04'];
    const draft = {
      now: ['alpha:F-001-T03'],
      areas: { 'alpha:core': ['alpha:F-001-T02', 'alpha:F-001-T01'] },
    };
    assert.deepEqual(orderAfterPositions(order, nodes, draft), [
      'alpha:F-001-T03',
      'alpha:F-001-T02',
      'alpha:F-002-T01',
      'alpha:F-001-T01',
      'alpha:F-001-T04',
    ]);
    assert.deepEqual(orderAfterPositions(order, nodes, empty), [
      'alpha:F-001-T01',
      'alpha:F-002-T01',
      'alpha:F-001-T02',
      'alpha:F-001-T03',
      'alpha:F-001-T04',
    ]);
  });
});
