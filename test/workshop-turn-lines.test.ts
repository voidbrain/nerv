// F-164-T82 (owner 2026-12-05 on Your turn: "can be cards like tasks, dependency arrows if needed"): a Waiting or
// Blocked group whose steps wait on unfinished steps is drawn with lines: the group's cards, then each unfinished step
// they wait on that is not in the group (shown for its line, dimmed), and one line per dependency between them. A
// group whose steps wait on nothing draws no lines and stays a grid. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { turnLines, yourTurn } from '../src/workshop-turn.ts';

const { nodes } = readWorkGraphAnswer({
  version: 1,
  nodes: [
    { id: 'alpha:F-001-T01', repo: 'alpha', state: 'available', ownerKind: 'decision' },
    { id: 'alpha:F-001-T02', repo: 'alpha', state: 'available' },
    { id: 'alpha:F-001-T03', repo: 'alpha', state: 'done' },
    {
      id: 'alpha:F-001-T04',
      repo: 'alpha',
      state: 'locked',
      ownerKind: 'procedure',
      dependsOn: ['alpha:F-001-T01', 'alpha:F-001-T03'],
    },
    { id: 'alpha:F-001-T05', repo: 'alpha', state: 'locked', ownerKind: 'decision', dependsOn: ['alpha:F-001-T04'] },
    { id: 'alpha:F-001-T06', repo: 'alpha', state: 'locked', ownerKind: 'decision', dependsOn: ['alpha:F-001-T02'] },
    { id: 'alpha:F-001-T07', repo: 'alpha', state: 'blocked', ownerKind: 'procedure' },
  ],
  edges: [],
});

describe('F-164-T82 Your turn lines', () => {
  const turn = yourTurn(nodes, []);
  it('a waiting group: its cards, the unfinished steps they wait on (dimmed), a line per dependency', () => {
    const lines = turnLines(
      turn.waiting.map((w) => w.node),
      nodes,
    );
    assert.deepEqual(
      lines.cards.map((n) => n.id),
      ['alpha:F-001-T01', 'alpha:F-001-T02', 'alpha:F-001-T04', 'alpha:F-001-T05', 'alpha:F-001-T06'],
    );
    assert.deepEqual([...lines.context], ['alpha:F-001-T01', 'alpha:F-001-T02']);
    assert.deepEqual(lines.edges, [
      { from: 'alpha:F-001-T01', to: 'alpha:F-001-T04' },
      { from: 'alpha:F-001-T04', to: 'alpha:F-001-T05' },
      { from: 'alpha:F-001-T02', to: 'alpha:F-001-T06' },
    ]);
  });

  it('a group that waits on nothing draws no lines', () => {
    const lines = turnLines(turn.blocked, nodes);
    assert.deepEqual(lines.edges, []);
    assert.deepEqual(lines.context.size, 0);
  });
});
