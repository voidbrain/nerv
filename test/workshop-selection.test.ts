// F-164-T13: the Workshop's selection (Shift-click ranges in queue order, an area's open steps), its totals bar and
// its bulk actions on queues and Parked, as one positions change. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  openStepsOfAreas,
  positionsAfterBulk,
  selectionAfterPick,
  selectionTotals,
} from '../src/workshop-selection.ts';
import type { Positions } from '../src/workshop-positions.ts';

const order = ['acme:F-001-T01', 'acme:F-001-T02', 'acme:F-002-T01', 'acme:F-002-T02', 'acme:F-003-T01'];
const [a, b, c, d, e] = order as [string, string, string, string, string];

describe('F-164-T13 selectionAfterPick', () => {
  it('toggles one step without Shift', () => {
    assert.deepEqual(selectionAfterPick([], b, false, order), [b]);
    assert.deepEqual(selectionAfterPick([b, d], b, false, order), [d]);
  });
  it('Shift adds the range from the last picked step, forwards and backwards, keeping what was picked', () => {
    assert.deepEqual(selectionAfterPick([e, b], d, true, order), [e, b, c, d]);
    assert.deepEqual(selectionAfterPick([d], a, true, order), [d, c, b, a]);
  });
  it('Shift with nothing picked, or an end outside the order, is a plain toggle', () => {
    assert.deepEqual(selectionAfterPick([], c, true, order), [c]);
    assert.deepEqual(selectionAfterPick(['acme:F-009-T01'], c, true, order), ['acme:F-009-T01', c]);
  });
});

describe('F-164-T13 openStepsOfAreas', () => {
  it('lists the open steps of the picked areas in queue order', () => {
    const nodes = [
      { id: e, repo: 'acme', area: 'alpha', state: 'ready' },
      { id: a, repo: 'acme', area: 'alpha', state: 'ready' },
      { id: b, repo: 'acme', area: 'alpha', state: 'done' },
      { id: c, repo: 'acme', area: 'beta', state: 'ready' },
      { id: d, repo: 'acme', area: 'gamma', state: 'blocked' },
    ];
    assert.deepEqual(openStepsOfAreas(nodes, ['acme:alpha', 'acme:gamma'], order), [a, d, e]);
  });
});

describe('F-164-T13 selectionTotals', () => {
  const nodes = [
    { id: a, state: 'ready', remainingHours: 1.5, ownerHours: null },
    { id: b, state: 'ready', remainingHours: 0.25, ownerHours: 0.5, ownerKind: 'check' },
    { id: c, state: 'done', remainingHours: 4, ownerHours: null },
    { id: d, state: 'blocked', remainingHours: null, ownerHours: null },
  ];
  it('splits agent and owner hours over the open picked steps, with the latest forecast end', () => {
    const ends = [
      { id: a, workEndHigh: 2_000 },
      { id: b, workEndHigh: 5_000 },
      { id: e, workEndHigh: 9_000 },
    ];
    assert.deepEqual(selectionTotals(nodes, [a, b, c, d], ends), {
      steps: 3,
      agentHours: 1.5,
      ownerHours: 0.5,
      finish: 5_000,
    });
  });
  it('has no finish when the forecast schedules none of them', () => {
    assert.equal(selectionTotals(nodes, [d], []).finish, null);
  });
});

describe('F-164-T13 positionsAfterBulk', () => {
  const base: Positions = {
    now: [a, c],
    areas: { 'acme:alpha': [a, b, c] },
    queues: [[a], [b, e]],
    parked: [d],
  };
  it('moves every picked step last into one queue in the order picked, an emptied queue taken out after', () => {
    assert.deepEqual(positionsAfterBulk(base, [d, a], { kind: 'queue', queue: 1 }).queues, [[b, e, d, a]]);
    const moved = positionsAfterBulk(base, [d, a], { kind: 'queue', queue: 1 });
    assert.deepEqual(moved.parked, []);
    assert.deepEqual(moved.now, base.now);
  });
  it('a queue past the last is a new queue', () => {
    assert.deepEqual(positionsAfterBulk(base, [c, b], { kind: 'queue', queue: 2 }).queues, [[a], [e], [c, b]]);
  });
  it('parks them all: out of Now, the areas and every queue', () => {
    assert.deepEqual(positionsAfterBulk(base, [a, b, d], { kind: 'park' }), {
      now: [c],
      areas: { 'acme:alpha': [c] },
      queues: [[e]],
      parked: [a, b, d],
    });
  });
  it('unparks them all, the rest unchanged', () => {
    assert.deepEqual(positionsAfterBulk(base, [d, a], { kind: 'unpark' }), { ...base, parked: [] });
  });
});
