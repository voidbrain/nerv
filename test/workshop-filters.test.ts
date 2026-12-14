// F-164-T62: the Workshop's Lane and Goal filters as type-to-search options, each with its description as the hint (a
// goal's title). F-164-T86 (requirement changed, owner 2026-12-06): the Area filter is gone, the Areas panel picks
// areas. F-169-T15 (requirement changed, owner 2026-12-09 "replace"): the Project filter is gone, the search's project
// toggles pick projects. Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  bridgeHidden,
  filterOptions,
  keepsQueue,
  narrowGraph,
  queueCounts,
  readHiddenCategories,
  stepQueues,
} from '../src/workshop-filters.ts';

it('gives each filter its options with the description as the hint, "all" first', () => {
  const o = filterOptions({
    all: 'All',
    noGoal: 'No goal',
    lanes: ['agent', 'owner'],
    goals: [{ id: 'alpha:F-001-T01', title: 'Invented first step' }],
  });
  assert.deepEqual(Object.keys(o), ['lane', 'goal'], 'no Project filter');
  assert.deepEqual(o.lane, [
    { value: '', label: 'All' },
    { value: 'agent', label: 'agent' },
    { value: 'owner', label: 'owner' },
  ]);
  assert.deepEqual(o.goal, [
    { value: '', label: 'No goal' },
    { value: 'alpha:F-001-T01', label: 'alpha:F-001-T01', hint: 'Invented first step' },
  ]);
});

// F-164-T60 (owner 2026-12-04): a category filter hides any category from the graph; lines through a hidden step join
// its neighbours, marked bridged so they draw dashed.
it('reads the hidden categories kept on this device, known ones only', () => {
  assert.deepEqual(readHiddenCategories('["owner-check","docs","nope",3]'), ['owner-check', 'docs']);
  assert.deepEqual(readHiddenCategories('not json'), []);
  assert.deepEqual(readHiddenCategories(null), []);
  assert.deepEqual(readHiddenCategories('{"docs":true}'), []);
});

it('joins the shown steps a hidden chain links, once, and keeps the lines between shown steps', () => {
  const e = (from: string, to: string, crossRepo = false) => ({ from, to, crossRepo });
  const edges = [
    e('a:1', 'a:2'),
    e('a:2', 'a:3'),
    e('a:3', 'b:4', true),
    e('a:1', 'a:5'),
    e('a:5', 'a:6'),
    e('a:1', 'a:6'),
  ];
  assert.deepEqual(bridgeHidden(edges, new Set()), edges, 'nothing hidden: the lines as they are');
  assert.deepEqual(bridgeHidden(edges, new Set(['a:2', 'a:3', 'a:5'])), [
    e('a:1', 'a:6'),
    { from: 'a:1', to: 'b:4', crossRepo: true, bridged: true },
  ]);
});

// F-185-T06: each step's queue, from NERV's queue state (each queue's current batch), and the Queue filter's pick.
it('names the queue whose current batch holds each step', () => {
  const q = stepQueues([
    { queue: 1, steps: [{ step: 'a:1' }, { step: 'a:2' }] },
    { queue: 2, steps: [{ step: 'b:1' }] },
  ]);
  assert.deepEqual(
    [...q],
    [
      ['a:1', 1],
      ['a:2', 1],
      ['b:1', 2],
    ],
  );
});

it('keeps a step for a queue pick: all, one queue, or the steps in no queue', () => {
  assert.equal(keepsQueue('', undefined), true);
  assert.equal(keepsQueue('', 2), true);
  assert.equal(keepsQueue('2', 2), true);
  assert.equal(keepsQueue('2', 1), false);
  assert.equal(keepsQueue('2', undefined), false);
  assert.equal(keepsQueue('none', undefined), true);
  assert.equal(keepsQueue('none', 1), false);
});

// F-164-T81: the side column's Queues section picks Parked or Not ranked too; a click filters the views like the
// Queue filter. Not ranked: open work the solution order does not place (B-197's words).
it('keeps the parked or the not ranked steps for those picks', () => {
  const plain = { parked: false, unranked: false };
  assert.equal(keepsQueue('parked', undefined, { parked: true, unranked: false }), true);
  assert.equal(keepsQueue('parked', undefined, plain), false);
  assert.equal(keepsQueue('unranked', undefined, { parked: false, unranked: true }), true);
  assert.equal(keepsQueue('unranked', 1, plain), false);
  assert.equal(keepsQueue('1', 1, plain), true, 'a queue pick ignores the rest');
});

it('counts the open steps of each queue, the parked and the not ranked ones', () => {
  const s = (id: string, extra: Partial<{ state: string; parked: boolean; unranked: boolean }> = {}) => ({
    id,
    state: 'available',
    parked: false,
    unranked: false,
    ...extra,
  });
  const queues = new Map([
    ['a:1', 2],
    ['a:2', 1],
    ['a:3', 1],
    ['a:4', 1],
  ]);
  assert.deepEqual(
    queueCounts(
      [
        s('a:1'),
        s('a:2'),
        s('a:3', { state: 'done' }),
        s('a:5', { parked: true }),
        s('a:6', { unranked: true }),
        s('a:7', { unranked: true }),
        s('a:8', { state: 'done', unranked: true }),
      ],
      queues,
    ),
    {
      queues: [
        { queue: 1, steps: 1 },
        { queue: 2, steps: 1 },
      ],
      parked: 1,
      unranked: 2,
    },
    'done steps and steps outside the graph do not count; queues in number order',
  );
  assert.deepEqual(queueCounts([], new Map()), { queues: [], parked: 0, unranked: 0 });
});

it('narrows a graph to the kept steps, joining the lines through the others', () => {
  const g = {
    nodes: [{ id: 'a:1' }, { id: 'a:2' }, { id: 'a:3' }],
    edges: [
      { from: 'a:1', to: 'a:2', crossRepo: false },
      { from: 'a:2', to: 'a:3', crossRepo: false },
    ],
    partial: false,
  };
  const n = narrowGraph(g, (x) => x.id !== 'a:2');
  assert.deepEqual(
    n.nodes.map((x) => x.id),
    ['a:1', 'a:3'],
  );
  assert.deepEqual(n.edges, [{ from: 'a:1', to: 'a:3', crossRepo: false, bridged: true }]);
  assert.equal(n.partial, false);
  assert.equal(
    narrowGraph(g, () => true),
    g,
    'nothing taken out: the same graph',
  );
});
