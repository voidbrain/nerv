// F-150-T01: the pure helpers of the mirrored bricks sortable list (bx-sortable-list, bricks 0.6.0): moveItem keeps
// the bricks semantics and fillTemplate fills the announcement templates the card passes in its own voice.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fillTemplate, moveItem } from '../web/src/sortable-list-layout.ts';

describe('F-150 moveItem mirrors the bricks contract', () => {
  const ids = ['a', 'b', 'c'];
  it('moves an item to a clamped position', () => {
    assert.deepEqual(moveItem(ids, 0, 2), ['b', 'c', 'a']);
    assert.deepEqual(moveItem(ids, 2, 0), ['c', 'a', 'b']);
    assert.deepEqual(moveItem(ids, 0, 99), ['b', 'c', 'a']);
    assert.deepEqual(moveItem(ids, 2, -5), ['c', 'a', 'b']);
  });
  it('returns the same array when nothing moves', () => {
    assert.equal(moveItem(ids, 1, 1), ids);
    assert.equal(moveItem(ids, -1, 0), ids);
    assert.equal(moveItem(ids, 3, 0), ids);
    assert.equal(moveItem([], 0, 0).length, 0);
  });
  it('never mutates the input', () => {
    const input = ['a', 'b', 'c'];
    moveItem(input, 0, 2);
    assert.deepEqual(input, ['a', 'b', 'c']);
  });
});

describe('F-150 fillTemplate', () => {
  it('fills named placeholders and leaves unknown ones alone', () => {
    assert.equal(
      fillTemplate('{label} moved to position {pos} of {count}.', { label: 'alpha:F-001', pos: 2, count: 3 }),
      'alpha:F-001 moved to position 2 of 3.',
    );
    assert.equal(fillTemplate('no placeholders', {}), 'no placeholders');
    assert.equal(fillTemplate('{missing}', {}), '{missing}');
  });
});

// B-197 (owner 2026-12-03): while dragging, the rows between the dragged row's slot and the drop point move out of
// the way live, by the dragged row's height, so the gap shows where it will land.
describe('B-197 gapShifts opens the gap live', async () => {
  const { gapShifts } = await import('../web/src/sortable-list-layout.ts');
  it('moving down shifts the rows it passes up; moving up shifts them down; others stay', () => {
    const ids = ['a', 'b', 'c', 'd'];
    assert.deepEqual(gapShifts(ids, 'a', 2, 40), { b: -40, c: -40, d: 0 });
    assert.deepEqual(gapShifts(ids, 'd', 1, 40), { a: 0, b: 40, c: 40 });
    assert.deepEqual(gapShifts(ids, 'b', 1, 40), { a: 0, c: 0, d: 0 });
  });
});

it('B-206: the drop slot comes from the layout boxes taken at grab time; the landing top follows the move', async () => {
  const { dropSlot, landingTop } = await import('../web/src/sortable-list-layout.ts');
  const others = [
    { top: 50, bottom: 90 },
    { top: 100, bottom: 160 },
  ];
  assert.deepEqual(
    [10, 69, 71, 129, 131, 500].map((y) => dropSlot(others, y)),
    [0, 0, 1, 1, 2, 2],
  );
  // The dragged row (top 0, 40 high) was first: staying, moving past one row, and past both.
  assert.equal(landingTop(others, 0, 0, 0, 40), 0);
  assert.equal(landingTop(others, 0, 1, 0, 40), 50);
  assert.equal(landingTop(others, 0, 2, 0, 40), 120);
  // Moving up lands on the top of the row it now precedes.
  assert.equal(landingTop(others, 2, 0, 170, 40), 50);
});
