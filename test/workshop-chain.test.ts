// F-164-T64 (owner 2026-12-05: "Flagged gaps: 22 / 0 / 0 / 0, Critical path: 16.75 h (partial): explain again …
// so unify"; "probably table is fine, just unify and better explain"): the critical path and the gaps are one block,
// each row saying in words what it counts, pure part. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chainGaps } from '../src/workshop-cards.ts';

describe('F-164-T64 what the longest chain does not count', () => {
  it('lists only the kinds of gap that are not zero, each with what it counts, in a fixed order', () => {
    assert.deepEqual(
      chainGaps({
        recordsWithoutSteps: ['alpha:F-002', 'beta:F-011'],
        missingEstimate: [],
        danglingPrerequisites: [{ from: 'alpha:F-001-T02', target: 'alpha:F-000-T09' }],
        brokenChains: [
          { from: 'beta:F-010-T01', target: 'gamma:F-001-T01', reason: 'unreadable-repository' },
          { from: 'beta:F-010-T01', target: 'gamma:F-001-T02', reason: 'unreadable-repository' },
        ],
      }),
      [
        { kind: 'noSteps', ids: ['alpha:F-002', 'beta:F-011'] },
        { kind: 'dangling', ids: ['alpha:F-001-T02'] },
        { kind: 'broken', ids: ['beta:F-010-T01'] },
      ],
    );
    assert.deepEqual(
      chainGaps({ recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] }),
      [],
    );
  });
});
