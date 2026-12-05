// F-164-T46 (owner 2026-12-04: "like an extract of the tree branch(es)"): the task panel shows a step's branches,
// what it needs above and what waits on it below, as a small tree, pure part. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { branchRows } from '../web/src/work-graph-layout.ts';

const node = (id: string, dependsOn: string[] = []) => ({ id, dependsOn });
// a <- b <- c <- d <- f, c <- e, and g needs both a and b (a diamond under c's prerequisites)
const NODES = [
  node('a'),
  node('b', ['a']),
  node('c', ['b']),
  node('d', ['c']),
  node('e', ['c']),
  node('f', ['d']),
  node('g', ['a', 'b']),
];

describe('F-164-T46 a step branches as a small tree', () => {
  it('lists what it needs above and what waits on it below, each step once, nested by level', () => {
    assert.deepEqual(branchRows(NODES, 'c'), {
      needs: [
        { id: 'b', depth: 1 },
        { id: 'a', depth: 2 },
      ],
      waits: [
        { id: 'd', depth: 1 },
        { id: 'f', depth: 2 },
        { id: 'e', depth: 1 },
      ],
      more: 0,
    });
    assert.deepEqual(branchRows(NODES, 'g').needs, [
      { id: 'a', depth: 1 },
      { id: 'b', depth: 1 },
    ]);
    assert.deepEqual(branchRows(NODES, 'zz'), { needs: [], waits: [], more: 0 });
  });

  it('keeps the tree small: past 24 rows the rest is counted', () => {
    const chain = Array.from({ length: 40 }, (_, i) => node(`s${i}`, i ? [`s${i - 1}`] : []));
    const b = branchRows(chain, 's20');
    assert.equal(b.needs.length + b.waits.length, 24);
    assert.equal(b.more, 39 - 24);
  });
});
