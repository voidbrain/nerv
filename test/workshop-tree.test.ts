import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { treeGoals, treeRows } from '../web/src/work-graph-tree.ts';

// F-164-T07 (design 5b, "Critical-path tree"): the goal's prerequisites as nested cards, the critical path expanded,
// blocked subtrees compacted to one line with a count and owner hours, done subtrees to "N done". Invented data.
type N = {
  id: string;
  state: string;
  dependsOn: string[];
  unlocks: string[];
  onCriticalPath: boolean;
  ownerHours: number | null;
  remainingHours: number | null;
};
const n = (id: string, state: string, dependsOn: string[], extra: Partial<N> = {}): N => ({
  id,
  state,
  dependsOn,
  unlocks: [],
  onCriticalPath: false,
  ownerHours: null,
  remainingHours: 1,
  ...extra,
});
// goal ← a (critical) ← b (critical); goal ← c (blocked) ← d; goal ← e (done) ← f (done); goal ← g ← h; b ← x (outside the graph)
const NODES = [
  n('goal', 'locked', ['a', 'c', 'e', 'g'], { onCriticalPath: true }),
  n('a', 'locked', ['b'], { onCriticalPath: true }),
  n('b', 'available', ['x'], { onCriticalPath: true }),
  n('c', 'blocked', ['d'], { ownerHours: 0.5 }),
  n('d', 'blocked', [], { ownerHours: 1 }),
  n('e', 'done', ['f']),
  n('f', 'done', []),
  n('g', 'locked', ['h']),
  n('h', 'available', []),
  n('other', 'available', []),
];
for (const x of NODES) x.unlocks = NODES.filter((y) => y.dependsOn.includes(x.id)).map((y) => y.id);
const RANK = new Map([
  ['g', 1],
  ['a', 2],
]);
const show = (rows: ReturnType<typeof treeRows>) =>
  rows.map((r) =>
    r.kind === 'node'
      ? `${'  '.repeat(r.depth)}${r.node.id}${r.critical ? '*' : ''}${r.hasChildren ? (r.expanded ? ' -' : ' +') : ''}${r.repeat ? ' ^' : ''}`
      : `${'  '.repeat(r.depth)}[${r.kind} ${r.count}${r.kind === 'blocked' ? ` ${r.ownerHours}h` : ''}${r.expanded ? ' -' : ' +'}]`,
  );

describe('F-164-T07 critical-path tree', () => {
  it('nests the prerequisites, expands the critical path, compacts blocked and done subtrees, orders by rank', () => {
    assert.deepEqual(show(treeRows(NODES, 'goal', RANK, new Set())), [
      'goal* -',
      '  g +',
      '  a* -',
      '    b*',
      '  [blocked 2 1.5h +]',
      '  [done 2 +]',
    ]);
  });

  it('expands a node, a blocked line and a done line by key, and marks a node already shown', () => {
    const nodes = [...NODES.map((x) => ({ ...x }))];
    nodes.find((x) => x.id === 'h')!.dependsOn = ['b'];
    const rows = treeRows(nodes, 'goal', RANK, new Set(['g', 'goal/blocked', 'goal/done']));
    assert.deepEqual(show(rows), [
      'goal* -',
      '  g -',
      '    h -',
      '      b* ^',
      '  a* -',
      '    b*',
      '  [blocked 2 1.5h -]',
      '  c -',
      '    d',
      '  [done 2 -]',
      '  e -',
      '    f',
    ]);
  });

  it('a critical node the owner closed folds its subtree', () => {
    assert.deepEqual(show(treeRows(NODES, 'goal', RANK, new Set(['a']))), [
      'goal* -',
      '  g +',
      '  a* +',
      '  [blocked 2 1.5h +]',
      '  [done 2 +]',
    ]);
  });

  it('every row has a stable key for collapse state and keyboard focus', () => {
    const rows = treeRows(NODES, 'goal', RANK, new Set(['goal/blocked']));
    const keys = rows.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.ok(keys.includes('goal/blocked'));
  });

  it('goals are the open steps nothing open waits on, the critical path end first, then by rank', () => {
    assert.deepEqual(treeGoals(NODES, ['b', 'a', 'goal'], RANK), ['goal', 'other']);
    assert.deepEqual(treeGoals(NODES, [], RANK), ['goal', 'other']);
    assert.deepEqual(treeGoals([], [], RANK), []);
  });
});
