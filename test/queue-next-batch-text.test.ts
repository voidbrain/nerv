// F-185-T40: the report's Next batch text is capped like the other sections: a fixed number of steps, then "+N more".
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NEXT_STEPS_MAX, nextBatchText } from '../src/queue-close.ts';

const steps = (n: number) => Array.from({ length: n }, (_, i) => `alpha:F-0${String(10 + i)}-T01`);

describe('nextBatchText', () => {
  it('names every step when they fit', () => {
    assert.equal(
      nextBatchText('batch 2 frozen: 2 steps.', steps(2)),
      'batch 2 frozen: 2 steps. Steps: alpha:F-010-T01, alpha:F-011-T01.',
    );
  });

  it('caps a long next batch at the step limit, then "+N more"', () => {
    const text = nextBatchText('batch 2 frozen: 30 steps.', steps(30));
    assert.match(text, new RegExp(` \\+${30 - NEXT_STEPS_MAX} more\\.$`));
    assert.equal(text.split('alpha:').length - 1, NEXT_STEPS_MAX);
  });

  it('cuts a long note and keeps a note with no steps', () => {
    assert.ok(nextBatchText('n'.repeat(2000), []).length <= 300);
    assert.equal(nextBatchText('no step can start now.', []), 'no step can start now.');
  });
});
