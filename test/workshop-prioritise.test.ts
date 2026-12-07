// F-164-T04: "Prioritise these" numbers a selection 1..n at the head of Now and pulls each step's unfinished
// prerequisites ahead of it (named as added); the order never puts a step before one it depends on. Invented graph.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { positionsAfterPrioritise } from '../src/workshop-positions.ts';

const node = (id: string, dependsOn: string[] = [], state = 'available') => ({
  id: `alpha:${id}`,
  repo: 'alpha',
  area: 'core',
  state,
  dependsOn: dependsOn.map((d) => `alpha:${d}`),
});
// T03 needs T02, which needs T01 (done); T05 needs T04; T06 stands alone; T07 is already pinned.
const nodes = [
  node('F-001-T01', [], 'done'),
  node('F-001-T02', ['F-001-T01'], 'available'),
  node('F-001-T03', ['F-001-T02'], 'locked'),
  node('F-001-T04'),
  node('F-001-T05', ['F-001-T04'], 'locked'),
  node('F-001-T06'),
  node('F-001-T07'),
];
const positions = { now: ['alpha:F-001-T07', 'alpha:F-001-T04'], areas: { 'alpha:core': ['alpha:F-001-T06'] } };

describe('F-164-T04: Prioritise these', () => {
  it('puts the selection first, in the order picked, each after its unfinished prerequisites', () => {
    const r = positionsAfterPrioritise(positions, nodes, ['alpha:F-001-T06', 'alpha:F-001-T03', 'alpha:F-001-T05']);
    assert.deepEqual(r.positions.now, [
      'alpha:F-001-T06',
      'alpha:F-001-T02',
      'alpha:F-001-T03',
      'alpha:F-001-T04',
      'alpha:F-001-T05',
      'alpha:F-001-T07',
    ]);
    // The done T01 is not pulled; T02 and T04 were not picked, so they show as added.
    assert.deepEqual(r.added, ['alpha:F-001-T02', 'alpha:F-001-T04']);
    assert.deepEqual(r.positions.areas, positions.areas, 'each step keeps its place in its area');
  });

  it('never puts a step before a prerequisite, even when the owner picks them the other way round', () => {
    const r = positionsAfterPrioritise(positions, nodes, ['alpha:F-001-T05', 'alpha:F-001-T04']);
    assert.deepEqual(r.positions.now.slice(0, 2), ['alpha:F-001-T04', 'alpha:F-001-T05']);
    assert.deepEqual(r.added, []);
  });

  it('skips a done or unknown step and leaves the positions alone when nothing is left', () => {
    const r = positionsAfterPrioritise(positions, nodes, ['alpha:F-001-T01', 'alpha:F-009-T01']);
    assert.deepEqual(r.positions, positions);
    assert.deepEqual(r.added, []);
  });

  it('a prerequisite cycle in the data does not loop', () => {
    const loop = [node('F-002-T01', ['F-002-T02']), node('F-002-T02', ['F-002-T01'])];
    const r = positionsAfterPrioritise({ now: [], areas: {} }, loop, ['alpha:F-002-T01']);
    assert.deepEqual(r.positions.now, ['alpha:F-002-T02', 'alpha:F-002-T01']);
  });
});
