// B-284: the Now lane keeps finished steps. Now counts and shows open steps only, and Arrange offers to drop the done
// pins as one positions draft (one reorder proposal to the Coordinator). Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nowLane } from '../src/workshop-areas.ts';
import { positionsWithoutDonePins } from '../src/workshop-positions.ts';

const base = { repo: 'alpha', title: 'Invented', area: 'core', pinned: true, status: 'planned' };

describe('B-284 Now counts open steps only', () => {
  it('leaves out a pinned step that is done (closed or verified)', () => {
    const lane = nowLane([
      { ...base, id: 'alpha:F-001-T01', placement: 1, state: 'done', status: 'closed' },
      { ...base, id: 'alpha:F-001-T02', placement: 2, state: 'done', status: 'verified' },
      { ...base, id: 'alpha:F-001-T03', placement: 3, state: 'available' },
    ]);
    assert.deepEqual(
      lane.map((n) => n.id),
      ['alpha:F-001-T03'],
    );
  });
});

describe('B-284 Remove the done pins', () => {
  const nodes = [
    { id: 'alpha:F-001-T01', state: 'done' },
    { id: 'alpha:F-001-T02', state: 'available' },
    { id: 'beta:B-002-T01', state: 'done' },
  ];
  it('drops the done pins and keeps the open ones in order, and the area places', () => {
    const positions = {
      now: ['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:B-002-T01'],
      areas: { 'alpha:core': ['x:F-009'] },
    };
    assert.deepEqual(positionsWithoutDonePins(positions, nodes), {
      now: ['alpha:F-001-T02'],
      areas: { 'alpha:core': ['x:F-009'] },
    });
  });
  it('returns null when no pin is done, so there is nothing to offer', () => {
    assert.equal(positionsWithoutDonePins({ now: ['alpha:F-001-T02'], areas: {} }, nodes), null);
  });
});
