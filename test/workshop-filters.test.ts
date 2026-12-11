// F-164-T62: the Workshop's Lane and Goal filters as type-to-search options, each with its description as the hint (a
// goal's title). F-164-T86 (requirement changed, owner 2026-12-06): the Area filter is gone, the Areas panel picks
// areas. F-169-T15 (requirement changed, owner 2026-12-09 "replace"): the Project filter is gone, the search's project
// toggles pick projects. Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { bridgeHidden, filterOptions, readHiddenCategories } from '../src/workshop-filters.ts';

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
