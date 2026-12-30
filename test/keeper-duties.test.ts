import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DUTIES, dutyProblems, FINDING_KINDS, type Duty } from '../src/keeper-duties.ts';

const without = (id: string) => DUTIES.filter((d) => d.id !== id);
const changed = (id: string, change: Record<string, unknown>) =>
  DUTIES.map((d) => (d.id === id ? { ...d, ...change } : d)) as Duty[];

test('F-256-T12: the table of duties holds: each has who does it and what it may cost', () => {
  assert.deepEqual(dutyProblems(DUTIES), []);
});

test('F-256-T12: a duty nobody does, or nobody known, is refused', () => {
  assert.match(dutyProblems(changed('main-ci', { by: undefined })).join('\n'), /main-ci: nobody does it/);
  assert.match(dutyProblems(changed('main-ci', { by: 'somebody' })).join('\n'), /main-ci: nobody does it/);
});

test('F-256-T12: a duty without a cost, or plain code that costs, is refused', () => {
  assert.match(dutyProblems(changed('main-ci', { cost: undefined })).join('\n'), /main-ci: it does not say what/);
  assert.match(dutyProblems(changed('main-ci', { cost: 'subscription' })).join('\n'), /main-ci: plain code costs/);
});

test('F-256-T12: a repair reviewed by the one who made it, or by nobody, is refused', () => {
  assert.match(dutyProblems(changed('repair', { reviewedBy: 'claude' })).join('\n'), /repair: reviewed by the one/);
  assert.match(dutyProblems(changed('repair', { reviewedBy: undefined })).join('\n'), /repair: nobody reviews/);
});

test('F-256-T12: a kind of finding that no duty looks for is refused, and so is a duty named twice', () => {
  for (const kind of FINDING_KINDS)
    assert.match(dutyProblems(without(kind)).join('\n'), new RegExp(`${kind}: no duty looks for it`));
  assert.match(dutyProblems([...DUTIES, DUTIES[0]!]).join('\n'), /named twice/);
});

test('F-256-T12: the keeper gives a review finding its outcome, and another reads it', () => {
  assert.equal(DUTIES.find((d) => d.id === 'finding-outcome')?.reviewedBy, 'reviewer');
  assert.match(
    dutyProblems(changed('finding-outcome', { reviewedBy: 'claude' })).join('\n'),
    /finding-outcome: reviewed by the one/,
  );
});

test('F-256-T12: a look is plain code: no finding comes from a model', () => {
  assert.match(dutyProblems(changed('coverage', { by: 'claude', cost: 'subscription' })).join('\n'), /only plain code/);
});
