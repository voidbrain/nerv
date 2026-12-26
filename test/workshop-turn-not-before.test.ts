// B-587-T01: Your turn leaves out an available owner step until its notBefore day (a 90-day key reminder is not
// "ready" the moment its prerequisite closes). The tab's number is the length of the ready list, with a fixed today.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { yourTurn } from '../src/workshop-turn.ts';

const graph = readWorkGraphAnswer({
  version: 1,
  nodes: [
    { id: 'alpha:F-001-T01', repo: 'alpha', state: 'available', ownerKind: 'procedure' },
    { id: 'alpha:F-001-T02', repo: 'alpha', state: 'available', ownerKind: 'procedure', notBefore: '2027-03-13' },
  ],
  edges: [],
});

describe('B-587-T01 Your turn and notBefore', () => {
  it('leaves an available owner step with a later notBefore out of the ready list and its number', () => {
    const turn = yourTurn(graph.nodes, [], '2026-12-23');
    assert.deepEqual(
      turn.now.map((n) => n.id),
      ['alpha:F-001-T01'],
    );
  });

  it('has the step on its day, and after', () => {
    for (const today of ['2027-03-13', '2027-04-01']) {
      const turn = yourTurn(graph.nodes, [], today);
      assert.deepEqual(
        turn.now.map((n) => n.id),
        ['alpha:F-001-T01', 'alpha:F-001-T02'],
      );
    }
  });
});
