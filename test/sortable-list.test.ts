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
