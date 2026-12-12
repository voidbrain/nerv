// F-181-T21: a what-if previews in the river: what it moves comes from comparing the plan's forecast with the
// what-if's (docs/design/river-v2.md, second pass, row 14). Invented ids and times only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatIfMoves, type WhatIfSide } from '../src/river-what-if.ts';

const H = 3_600_000;
const T0 = Date.parse('2026-12-14T12:00:00Z');

const plan: WhatIfSide = {
  batches: [
    { id: 'q1-b1', start: T0 },
    { id: 'q1-b2', start: T0 + 10 * H },
    { id: 'q2-b1', start: T0 + 2 * H },
  ],
  steps: [
    { id: 'Alpha:F-001-T01', end: T0 + 20 * H },
    { id: 'Alpha:F-001-T02', end: T0 + 30 * H },
  ],
  milestones: [{ id: 'area alpha:core', at: T0 + 4 * 24 * H }],
};

test('F-181-T21: a batch that starts earlier, a new batch, a step ready earlier and a milestone on a new day', () => {
  const whatIf: WhatIfSide = {
    batches: [
      { id: 'q1-b1', start: T0 },
      { id: 'q1-b2', start: T0 + 8 * H },
      { id: 'q2-b1', start: T0 + 2 * H },
      { id: 'q3-b1', start: T0 },
    ],
    steps: [
      { id: 'Alpha:F-001-T01', end: T0 + 16 * H },
      { id: 'Alpha:F-001-T02', end: T0 + 30 * H },
    ],
    milestones: [{ id: 'area alpha:core', at: T0 + 2 * 24 * H }],
  };
  assert.deepEqual(whatIfMoves(plan, whatIf), [
    { kind: 'batch', id: 'q1-b2', by: -2 * H },
    { kind: 'added', id: 'q3-b1' },
    { kind: 'step', id: 'Alpha:F-001-T01', at: T0 + 16 * H, was: T0 + 20 * H },
    { kind: 'milestone', id: 'area alpha:core', at: T0 + 2 * 24 * H, was: T0 + 4 * 24 * H },
  ]);
});

test('F-181-T21: moves under half an hour, a milestone on the same day and an unchanged plan move nothing', () => {
  const whatIf: WhatIfSide = {
    batches: plan.batches.map((b) => ({ ...b, start: b.start === null ? null : b.start - 20 * 60_000 })),
    steps: plan.steps.map((s) => ({ ...s, end: s.end - 29 * 60_000 })),
    milestones: [{ id: 'area alpha:core', at: T0 + 4 * 24 * H - 2 * H }],
  };
  assert.deepEqual(whatIfMoves(plan, whatIf), []);
  assert.deepEqual(whatIfMoves(plan, plan), []);
});

test('F-181-T21: a batch with no forecast start on one side, or gone from the what-if, is not a move', () => {
  const whatIf: WhatIfSide = {
    batches: [
      { id: 'q1-b1', start: null },
      { id: 'q2-b1', start: T0 + 2 * H },
    ],
    steps: [],
    milestones: [],
  };
  assert.deepEqual(whatIfMoves(plan, whatIf), []);
});
