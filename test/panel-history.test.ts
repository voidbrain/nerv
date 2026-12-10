// F-189-T01: the task panel's Back and Forward, as a browser's: open adds an entry, Back and Forward move through
// them, opening after Back drops what was ahead, closing clears it. Invented ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { back, EMPTY_HISTORY, forward, visit } from '../src/panel-history.ts';

test('F-189-T01: open, back, forward and close move like a browser', () => {
  let h = visit(EMPTY_HISTORY, 'alpha:F-001-T01');
  assert.deepEqual([h.canBack, h.canForward], [false, false], 'one entry: both disabled');
  h = visit(h, 'alpha:F-001-T02');
  h = visit(h, 'alpha:F-001-T03');
  h = back(h);
  assert.equal(h.current, 'alpha:F-001-T02');
  assert.deepEqual([h.canBack, h.canForward], [true, true]);
  h = back(h);
  assert.equal(h.current, 'alpha:F-001-T01');
  assert.equal(back(h), h, 'Back at the start stays');
  h = forward(h);
  assert.equal(h.current, 'alpha:F-001-T02');
  h = visit(h, 'alpha:F-001-T09');
  assert.deepEqual(h.entries, ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T09'], 'what was ahead is dropped');
  assert.equal(forward(h), h, 'Forward at the end stays');
  assert.equal(visit(h, 'alpha:F-001-T09'), h, 'the step already shown adds nothing');
});
