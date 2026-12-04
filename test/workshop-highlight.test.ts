// F-164-T19: hover and focus highlight the lines too, and tell blockers from blocked (owner 2026-12-03): the steps the
// focused one needs, at any depth, and the steps that wait on it, each with its own role; a dependency line takes the
// role of the side it joins, the order lines into and out of the focused step stay lit, every other line dims.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lineageRoles, lineRole } from '../web/src/work-graph-layout.ts';

const NODES = [
  { id: 'a', dependsOn: [] },
  { id: 'b', dependsOn: ['a'] },
  { id: 'c', dependsOn: ['b'] },
  { id: 'd', dependsOn: ['c', 'x'] },
  { id: 'x', dependsOn: [] },
  { id: 'z', dependsOn: [] },
];

describe('F-164-T19 roles', () => {
  it('names the focused step, what it needs at any depth and what waits on it at any depth', () => {
    const roles = lineageRoles(NODES, 'c');
    assert.deepEqual(Object.fromEntries([...roles].sort()), { a: 'needs', b: 'needs', c: 'self', d: 'waits' });
    assert.deepEqual(Object.fromEntries(lineageRoles(NODES, 'z')), { z: 'self' });
  });

  it('gives a line the role of its side; order lines touching the focused step are lit; the rest none', () => {
    const roles = lineageRoles(NODES, 'c');
    const dep = (from: string, to: string) => lineRole({ kind: 'dependency', from, to }, roles, 'c');
    assert.equal(dep('a', 'b'), 'needs');
    assert.equal(dep('b', 'c'), 'needs');
    assert.equal(dep('c', 'd'), 'waits');
    assert.equal(dep('x', 'd'), null);
    const flow = (from: string, to: string) => lineRole({ kind: 'flow', from, to }, roles, 'c');
    assert.equal(flow('b', 'c'), 'order');
    assert.equal(flow('c', 'z'), 'order');
    assert.equal(flow('a', 'b'), null);
  });
});
