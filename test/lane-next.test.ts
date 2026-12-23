import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextLaneRefs, parseLaneNext } from '../src/lane-next.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

/** F-223-T08: `lane propose --next N --category C` takes the next steps in the live work graph's order. Invented nodes. */
const node = (repo: string, stepId: string, placement: number | null, extra: Partial<WorkGraphNode> = {}) =>
  ({
    id: `${repo}:${stepId}`,
    repo,
    stepId,
    parent: stepId.slice(0, 5),
    kind: 'step',
    state: 'available',
    status: 'planned',
    category: 'code',
    agentReady: null,
    ownerKind: null,
    lane: 'agent',
    placement,
    claim: null,
    prs: [],
    dependsOn: [],
    remainingHours: 1,
    agentHours: 1,
    ownerHours: 0,
    ...extra,
  }) as unknown as WorkGraphNode;

/** Nothing taken, both invented repositories in codingRepos. */
const FREE = { taken: new Set<string>(), repos: new Set(['alpha', 'beta']) };

describe('F-223-T08 nextLaneRefs', () => {
  const nodes = [
    node('alpha', 'F-001-T01', 3),
    node('beta', 'F-002-T01', 1),
    node('alpha', 'F-001-T02', 2),
    node('beta', 'F-002-T02', 4, { category: 'docs' }),
    node('alpha', 'F-003-T01', 0, { state: 'locked' }),
    node('beta', 'F-004-T01', 5, { claim: { owner: 'x', branch: null, since: null, expires: null } }),
    node('beta', 'F-005-T01', 6, { prs: [{ number: 9, state: 'open', ci: null }] }),
    node('alpha', 'F-006-T01', 7, { dependsOn: ['alpha:F-001-T01'] }),
    node('beta', 'F-007-T01', 8, { ownerKind: 'answer' }),
    node('beta', 'F-008-T01', null),
  ];

  it('takes the next N of a category in the invented order, never the ones that cannot start', () => {
    assert.deepEqual(nextLaneRefs(nodes, { count: 3, category: 'code' }, FREE), [
      'beta:F-002-T01',
      'alpha:F-001-T02',
      'alpha:F-001-T01',
    ]);
  });

  it('keeps to one repository when asked, and returns fewer when fewer are ready', () => {
    assert.deepEqual(nextLaneRefs(nodes, { count: 9, category: 'code', repo: 'alpha' }, FREE), [
      'alpha:F-001-T02',
      'alpha:F-001-T01',
    ]);
    assert.deepEqual(nextLaneRefs(nodes, { count: 2, category: 'docs' }, FREE), ['beta:F-002-T02']);
  });

  it('leaves out a taken step and a repository outside codingRepos', () => {
    const only = { taken: new Set(['alpha:F-001-T02']), repos: new Set(['alpha']) };
    assert.deepEqual(nextLaneRefs(nodes, { count: 3, category: 'code' }, only), ['alpha:F-001-T01']);
  });

  it('follows a changed order: the same nodes with other placements give other steps', () => {
    const moved = nodes.map((n) => (n.id === 'alpha:F-001-T01' ? { ...n, placement: 0.5 } : n));
    assert.deepEqual(nextLaneRefs(moved, { count: 1, category: 'code' }, FREE), ['alpha:F-001-T01']);
  });
});

describe('F-223-T08 parseLaneNext', () => {
  it('accepts a count and a known category, and refuses the rest', () => {
    assert.deepEqual(parseLaneNext({ count: 2, category: 'code', repo: 'alpha' }), {
      count: 2,
      category: 'code',
      repo: 'alpha',
    });
    for (const bad of [
      null,
      { count: 0, category: 'code' },
      { count: 1.5, category: 'code' },
      { count: 31, category: 'code' },
      { count: 1, category: 'x' },
    ])
      assert.throws(() => parseLaneNext(bad));
    assert.throws(() => parseLaneNext({ count: 1, category: 'code', extra: 1 }), /takes count/);
  });
});
