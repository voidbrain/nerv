// F-258-T10: new hours for open steps, from what closed steps like them really took. Invented steps only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRise, propose, type MeasuredStep, type OpenStep } from '../src/new-hours.ts';

const sizeOf = (h: number) => (h <= 1 ? 'small' : 'medium');
const done = (project: string, n: number, estimate: number, working: number, kind = 'bug'): MeasuredStep[] =>
  Array.from({ length: n }, () => ({ project, kind, estimate, workingHours: working }));
const open = (hours: number | null, more: Partial<OpenStep> = {}): OpenStep => ({
  id: 'B-001-T01',
  kind: 'bug',
  first: hours,
  size: 'medium',
  hours,
  ...more,
});

test('F-258-T10: steps like the samples get new hours, with where these come from and how many they are', () => {
  const { lines } = propose('alpha', [open(4)], [...done('alpha', 5, 2, 1), ...done('beta', 9, 2, 2)], sizeOf);
  assert.deepEqual(lines, [
    { id: 'B-001-T01', kind: 'bug', size: 'medium', old: 4, new: 2, samples: 5, from: 'project' },
  ]);
});

test('F-258-T10: too few samples in the project: the same kind and size over all projects, and it says so', () => {
  const samples = [...done('alpha', 4, 2, 1), ...done('beta', 4, 2, 1)];
  const [line] = propose('alpha', [open(4)], samples, sizeOf).lines;
  assert.deepEqual([line?.new, line?.samples, line?.from], [2, 8, 'all']);
  const [idea] = propose('an-idea', [open(null, { size: 'medium' })], samples, sizeOf).lines;
  assert.deepEqual([idea?.old, idea?.new, idea?.from], [null, 1, 'all'], 'no hours of its own: what such steps took');
});

test('F-258-T10: too few anywhere, or another kind or size: nothing is proposed, and it is counted', () => {
  const samples = [...done('alpha', 4, 2, 1), ...done('alpha', 9, 1, 1), ...done('alpha', 9, 2, 1, 'docs')];
  assert.deepEqual(propose('alpha', [open(4)], samples, sizeOf), { lines: [], few: 1, before: 4, after: 4 });
});

test('F-258-T10: hours are in quarters and never under one; the first estimate decides, not an earlier proposal', () => {
  const samples = done('alpha', 5, 2, 0.02);
  const [line] = propose('alpha', [open(4)], samples, sizeOf).lines;
  assert.equal(line?.new, 0.25);
  const again = propose('alpha', [open(0.25, { first: 4 })], samples, sizeOf);
  assert.deepEqual(again, { lines: [], few: 0, before: 0.25, after: 0.25 });
});

test('F-258-T10: more hours than before are the owner’s to say yes to', () => {
  const { lines, before, after } = propose('alpha', [open(2)], done('alpha', 5, 2, 6), sizeOf);
  assert.equal(lines[0]?.new, 6);
  assert.equal(isRise(lines[0]!), true);
  assert.equal(isRise({ ...lines[0]!, old: 8 }), false);
  assert.deepEqual([before, after], [2, 6]);
});
