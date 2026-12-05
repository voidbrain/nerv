// F-164-T61 (owner 2026-12-04: "is F-024-T07 closed? … Depends on … should update relatives statuses"): each entry
// of the task panel's Depends on and Unlocks says where that step stands, pure part. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { depStatus } from '../src/workshop-cards.ts';

describe('F-164-T61 a prerequisite says where it stands', () => {
  it('reads done, to verify, your turn, ready, waiting, blocked, or not in the graph', () => {
    const n = (state: string, status = 'planned', ownerKind: string | null = null) => ({ state, status, ownerKind });
    assert.equal(depStatus(n('done', 'closed')), 'done');
    assert.equal(depStatus(n('locked', 'implemented')), 'verify');
    assert.equal(depStatus(n('available', 'planned', 'decision')), 'owner');
    assert.equal(depStatus(n('available')), 'ready');
    assert.equal(depStatus(n('locked')), 'waiting');
    assert.equal(depStatus(n('blocked')), 'blocked');
    assert.equal(depStatus(undefined), 'unknown');
  });
});
