// F-164-T62: the Workshop's Lane and Goal filters as type-to-search options, each with its description as the hint (a
// goal's title). F-164-T86 (requirement changed, owner 2026-12-06): the Area filter is gone, the Areas panel picks
// areas. F-169-T15 (requirement changed, owner 2026-12-09 "replace"): the Project filter is gone, the search's project
// toggles pick projects. Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { filterOptions } from '../src/workshop-filters.ts';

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
