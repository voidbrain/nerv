// F-181-T21: a what-if previews in the river: what it moves comes from comparing the plan's forecast with the
// what-if's (docs/design/river-v2.md, second pass, row 14). Invented ids and times only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slotMoves, whatIfMoves, type WhatIfSide } from '../src/river-what-if.ts';

const H = 3_600_000;
const T0 = Date.parse('2026-12-14T12:00:00Z');

// A batch moves by its steps: a what-if batch starts earlier than the plan batches that held its steps.
const plan: WhatIfSide = {
  batches: [
    { id: 'q1-b1', start: T0, steps: ['a1'] },
    { id: 'q1-b2', start: T0 + 10 * H, steps: ['a2'] },
    { id: 'q1-b3', start: T0 + 20 * H, steps: ['a3', 'a4'] },
    { id: 'q2-b1', start: T0 + 2 * H, steps: ['b1'] },
  ],
  steps: [
    { id: 'Alpha:F-001-T01', end: T0 + 20 * H },
    { id: 'Alpha:F-001-T02', end: T0 + 30 * H },
  ],
  milestones: [{ id: 'area alpha:core', at: T0 + 4 * 24 * H }],
};

test('F-181-T21: a batch whose steps start earlier, a new batch, a step ready earlier and a milestone on a new day', () => {
  const whatIf: WhatIfSide = {
    batches: [
      { id: 'q1-b1', start: T0, steps: ['a1'] },
      { id: 'q1-b2', start: T0 + 10 * H, steps: ['a4', 'a3'] },
      { id: 'q2-b1', start: T0 + 2 * H, steps: ['b1'] },
      { id: 'q3-b1', start: T0, steps: ['a2'] },
    ],
    steps: [
      { id: 'Alpha:F-001-T01', end: T0 + 16 * H },
      { id: 'Alpha:F-001-T02', end: T0 + 30 * H },
    ],
    milestones: [{ id: 'area alpha:core', at: T0 + 2 * 24 * H }],
  };
  assert.deepEqual(whatIfMoves(plan, whatIf), [
    { kind: 'batch', id: 'q1-b2', by: -10 * H },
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

test('F-181-T21: a batch with no forecast start, or whose steps no plan batch held, is not a move', () => {
  const whatIf: WhatIfSide = {
    batches: [
      { id: 'q1-b1', start: null, steps: ['a1'] },
      { id: 'q1-b2', start: T0, steps: ['c9'] },
      { id: 'q2-b1', start: T0 + 2 * H, steps: ['b1'] },
    ],
    steps: [],
    milestones: [],
  };
  assert.deepEqual(whatIfMoves(plan, whatIf), []);
});

test('B-505-T03: a milestone with no known day, before or with the what-if, moves nowhere', () => {
  const side = (at: number | null) => ({ batches: [], steps: [], milestones: [{ id: 'area alpha:core', at }] });
  const day = Date.parse('2030-01-07T09:00:00Z');
  assert.deepEqual(whatIfMoves(side(null), side(day)), []);
  assert.deepEqual(whatIfMoves(side(day), side(null)), []);
});

test('F-181-T21: a step in a session or night on another day names its old day, one in no slot before is new', () => {
  const night = (day: string, items: string[]) => ({ day, items });
  const planned = {
    sessions: [night('2026-12-14', ['a1', 'a2']), night('2026-12-15', ['a3'])],
    nights: [night('2026-12-14', ['n1'])],
  };
  const whatIf = {
    sessions: [night('2026-12-14', ['a1', 'a3', 'a4'])],
    nights: [night('2026-12-15', ['n1'])],
  };
  assert.deepEqual(
    [...slotMoves(planned, whatIf)],
    [
      ['a3', '2026-12-15'],
      ['a4', null],
      ['n1', '2026-12-14'],
    ],
  );
  assert.deepEqual([...slotMoves(planned, planned)], []);
});
