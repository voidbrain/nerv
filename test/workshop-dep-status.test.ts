// F-164-T61 (owner 2026-12-04: "is F-024-T07 closed? … Depends on … should update relatives statuses"): each entry
// of the task panel's Depends on and Unlocks says where that step stands, pure part. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { depDay, depStatus } from '../src/workshop-cards.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';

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

describe('F-164-T71 a calendar wait and a closing day beside a step', () => {
  it('names the day a step waits until, while it is ahead and the step is open', () => {
    const n = (state: string, notBefore: string | null, closedOn: string | null = null) => ({
      state,
      notBefore,
      closedOn,
    });
    assert.deepEqual(depDay(n('locked', '2026-12-15'), '2026-12-08'), { kind: 'until', day: '2026-12-15' });
    assert.equal(depDay(n('locked', '2026-12-08'), '2026-12-08'), null);
    assert.equal(depDay(n('available', null), '2026-12-08'), null);
  });

  it('names the day a finished step closed, and nothing when the graph does not know it', () => {
    assert.deepEqual(depDay({ state: 'done', notBefore: '2026-12-15', closedOn: '2026-12-05' }, '2026-12-08'), {
      kind: 'closed',
      day: '2026-12-05',
    });
    assert.equal(depDay({ state: 'done', notBefore: null, closedOn: null }, '2026-12-08'), null);
    assert.equal(depDay(undefined, '2026-12-08'), null);
  });

  it('reads notBefore from the live index, and nothing that is not a day', () => {
    const node = (notBefore: unknown) =>
      readWorkGraphAnswer({
        version: 1,
        nodes: [{ id: 'alpha:F-001-T01', repo: 'alpha', kind: 'step', title: 'Invented', state: 'locked', notBefore }],
        edges: [],
        repos: [],
      }).nodes[0]!.notBefore;
    assert.equal(node('2026-12-15'), '2026-12-15');
    assert.equal(node('soon'), null);
    assert.equal(node(undefined), null);
  });
});
