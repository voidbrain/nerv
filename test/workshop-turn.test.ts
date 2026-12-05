// F-164-T75 (owner 2026-12-05, on the Your turn tab: "are all the 98 items waiting for me or some in queue / blocked
// from other?", "maybe here the slack is useful?"): the owner's open steps in three groups, Now (available), Waiting
// (each with the unfinished steps it waits on) and Blocked; Now most urgent first, by slack, then the queue order.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { yourTurn } from '../src/workshop-turn.ts';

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
