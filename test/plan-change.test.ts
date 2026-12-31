import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyPlanChange, seenPlan, settlePending, type PlanStep } from '../src/plan-change.ts';

const base: PlanStep[] = [
  { id: 'nerv:F-001-T01', title: 'First' },
  { id: 'nerv:F-001-T02', title: 'Second' },
  { id: 'nerv:F-001-T03', title: 'Third' },
];
const ids = (steps: PlanStep[]) => steps.map((s) => s.id);

test('a moved step is seen before its merge, marked as not yet in Git', () => {
  const seen = seenPlan(base, [{ kind: 'move', id: 'nerv:F-001-T03', after: null }]);
  assert.deepEqual(ids(seen), ['nerv:F-001-T03', 'nerv:F-001-T01', 'nerv:F-001-T02']);
  assert.equal(seen[0]?.notInGit, true);
  assert.equal(seen[1]?.notInGit, undefined);
});

test('an added step goes after the one named, and a changed title shows at once', () => {
  const seen = seenPlan(base, [
    { kind: 'add', id: 'nerv:F-001-T04', title: 'Fourth', after: 'nerv:F-001-T01' },
    { kind: 'change', id: 'nerv:F-001-T03', title: 'Third, renamed' },
  ]);
  assert.deepEqual(ids(seen), ['nerv:F-001-T01', 'nerv:F-001-T04', 'nerv:F-001-T02', 'nerv:F-001-T03']);
  assert.equal(seen[3]?.title, 'Third, renamed');
  assert.equal(seen[3]?.notInGit, true);
  assert.equal(seen[1]?.notInGit, true);
});

test('a refused change leaves the plan as it was', () => {
  for (const change of [
    { kind: 'move', id: 'nerv:F-001-T09', after: null },
    { kind: 'move', id: 'nerv:F-001-T01', after: 'nerv:F-001-T09' },
    { kind: 'move', id: 'nerv:F-001-T01', after: 'nerv:F-001-T01' },
    { kind: 'add', id: 'nerv:F-001-T02', title: 'Again' },
    { kind: 'add', id: 'nerv:F-001-T04', title: '' },
    { kind: 'change', id: 'nerv:F-001-T09', title: 'None' },
  ] as const) {
    const result = applyPlanChange(base, change);
    assert.equal(result.ok, false);
    assert.deepEqual(result.steps, base);
  }
});

test('a pending change that cannot apply is left out of the view', () => {
  const seen = seenPlan(base, [{ kind: 'move', id: 'nerv:F-001-T09', after: null }]);
  assert.deepEqual(seen, base);
});

test('a change already in the plan from Git is settled, the others stay pending', () => {
  const merged: PlanStep[] = [base[2]!, base[0]!, base[1]!];
  const left = settlePending(merged, [
    { kind: 'move', id: 'nerv:F-001-T03', after: null },
    { kind: 'change', id: 'nerv:F-001-T01', title: 'First, renamed' },
  ]);
  assert.deepEqual(left, [{ kind: 'change', id: 'nerv:F-001-T01', title: 'First, renamed' }]);
});
