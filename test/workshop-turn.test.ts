// F-164-T75 (owner 2026-12-05, on the Your turn tab: "are all the 98 items waiting for me or some in queue / blocked
// from other?", "maybe here the slack is useful?"): the owner's open steps in three groups, Now (available), Waiting
// (each with the unfinished steps it waits on) and Blocked; Now most urgent first, by slack, then the queue order.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { skippedTwice, skipNeedsPerson, yourTurn } from '../src/workshop-turn.ts';

const graph = readWorkGraphAnswer({
  version: 1,
  nodes: [
    { id: 'alpha:F-001-T01', repo: 'alpha', state: 'available', ownerKind: 'decision', slack: 10 },
    { id: 'alpha:F-001-T02', repo: 'alpha', state: 'available', ownerKind: 'procedure', slack: 2 },
    {
      id: 'alpha:F-001-T03',
      repo: 'alpha',
      state: 'available',
      ownerKind: 'procedure',
      onCriticalPath: true,
      slack: 0,
    },
    { id: 'alpha:F-001-T04', repo: 'alpha', state: 'available', ownerKind: 'procedure' },
    { id: 'beta:F-002-T01', repo: 'beta', state: 'available' },
    { id: 'beta:F-002-T02', repo: 'beta', state: 'done' },
    {
      id: 'alpha:F-001-T05',
      repo: 'alpha',
      state: 'locked',
      ownerKind: 'decision',
      dependsOn: ['beta:F-002-T01', 'beta:F-002-T02'],
    },
    { id: 'alpha:F-001-T06', repo: 'alpha', state: 'blocked', ownerKind: 'procedure' },
    { id: 'alpha:F-001-T07', repo: 'alpha', state: 'done', ownerKind: 'procedure' },
    { id: 'alpha:F-001-T08', repo: 'alpha', state: 'available' },
  ],
  edges: [],
});

describe('F-164-T75 Your turn: Now, Waiting, Blocked', () => {
  const order = ['alpha:F-001-T04', 'alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T03'];
  const turn = yourTurn(graph.nodes, order);

  it('groups the open owner steps; done and agent steps are not the owner’s turn', () => {
    assert.deepEqual([turn.now.length, turn.waiting.length, turn.blocked.length], [4, 1, 1]);
    assert.equal(turn.blocked[0]!.id, 'alpha:F-001-T06');
  });

  it('Now is most urgent first: critical path, then the least slack, then no slack in queue order', () => {
    assert.deepEqual(
      turn.now.map((n) => n.id),
      ['alpha:F-001-T03', 'alpha:F-001-T02', 'alpha:F-001-T01', 'alpha:F-001-T04'],
    );
  });

  it('a waiting step names the unfinished steps it waits on', () => {
    assert.deepEqual(turn.waiting[0], {
      node: graph.nodes.find((n) => n.id === 'alpha:F-001-T05'),
      waitsOn: ['beta:F-002-T01'],
    });
  });
});

describe('F-185-T19 the steps skipped twice', () => {
  it('lists each open step a queue skipped twice in a row, once, with its latest reason, in the queue order', () => {
    const g = readWorkGraphAnswer({
      version: 1,
      nodes: [
        { id: 'alpha:F-002-T01', repo: 'alpha', state: 'available' },
        { id: 'alpha:F-002-T02', repo: 'alpha', state: 'available' },
        { id: 'alpha:F-002-T03', repo: 'alpha', state: 'done' },
      ],
      edges: [],
      repos: [],
    });
    const skipped = skippedTwice(
      g.nodes,
      [
        { queue: 1, batch: 2, step: 'alpha:F-002-T01', reason: 'waits on a design' },
        { queue: 1, batch: 4, step: 'alpha:F-002-T01', reason: 'needs a decision' },
        { queue: 2, batch: 3, step: 'alpha:F-002-T02', reason: null },
        { queue: 1, batch: 5, step: 'alpha:F-002-T03', reason: 'done since' },
        { queue: 1, batch: 5, step: 'alpha:F-009-T01', reason: 'not in the graph' },
      ],
      ['alpha:F-002-T02', 'alpha:F-002-T01'],
    );
    assert.deepEqual(
      skipped.map((s) => [s.node.id, s.reason]),
      [
        ['alpha:F-002-T02', null],
        ['alpha:F-002-T01', 'needs a decision'],
      ],
    );
  });

  it('B-428 leaves out a step already implemented, closed or superseded: nobody has to act on it', () => {
    const g = readWorkGraphAnswer({
      version: 1,
      nodes: [
        { id: 'alpha:F-003-T01', repo: 'alpha', state: 'available', status: 'implemented' },
        { id: 'alpha:F-003-T02', repo: 'alpha', state: 'available', status: 'closed' },
        { id: 'alpha:F-003-T03', repo: 'alpha', state: 'available', status: 'superseded' },
        { id: 'alpha:F-003-T04', repo: 'alpha', state: 'available', status: 'open' },
      ],
      edges: [],
      repos: [],
    });
    const entries = g.nodes.map((n) => ({ queue: 1, batch: 3, step: n.id, reason: 'already implemented' }));
    assert.deepEqual(
      skippedTwice(g.nodes, entries, []).map((s) => s.node.id),
      ['alpha:F-003-T04'],
    );
  });

  it('B-428-T02 keeps only skips stuck on a person: one waiting on a dependency, a release or an open PR stays with the agents', () => {
    const work = [
      'waits on F-110-T07',
      'skipped: waits on Bricks release',
      'not started; waits on 🧱 Bricks:F-049-T01',
      'open PR #1832 has to land first',
      'blocked by the pull request that moves the catalogue',
      'needs Bricks 0.35.0, not yet tagged',
      'depends on coordinator:F-032-T01',
    ];
    const person = [
      'needs a decision',
      'the owner picks reading 1 or 2',
      "a real model run that needs the owner's approval",
      'waits on the owner: a purchase',
      'asks the owner a question with no recorded answer (🧑)',
      'needs a check on the phone',
    ];
    for (const r of work) assert.equal(skipNeedsPerson(r), false, r);
    for (const r of person) assert.equal(skipNeedsPerson(r), true, r);
    assert.equal(skipNeedsPerson(null), true, 'no reason: the owner looks');
    const g = readWorkGraphAnswer({
      version: 1,
      nodes: [
        { id: 'alpha:F-004-T01', repo: 'alpha', state: 'available' },
        { id: 'alpha:F-004-T02', repo: 'alpha', state: 'available' },
      ],
      edges: [],
      repos: [],
    });
    assert.deepEqual(
      skippedTwice(
        g.nodes,
        [
          { queue: 1, batch: 3, step: 'alpha:F-004-T01', reason: 'waits on Bricks release' },
          { queue: 1, batch: 3, step: 'alpha:F-004-T02', reason: 'needs a decision: a or b' },
        ],
        [],
      ).map((s) => [s.node.id, s.reason]),
      [['alpha:F-004-T02', 'needs a decision: a or b']],
    );
  });
});
