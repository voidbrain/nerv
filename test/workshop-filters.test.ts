// F-164-T62: the Workshop's Project, Lane and Goal filters as type-to-search options, each with its description as the
// hint (a project's label, a goal's title). F-164-T86 (requirement changed, owner 2026-12-06): the Area filter is gone,
// the Areas panel picks areas, so its options and their B-234 names went with it. Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { filterOptions } from '../src/workshop-filters.ts';

it('gives each filter its options with the description as the hint, "all" first', () => {
  const o = filterOptions({
    all: 'All',
    noGoal: 'No goal',
    facets: { repos: ['alpha', 'beta'], lanes: ['agent', 'owner'] },
    repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    goals: [{ id: 'alpha:F-001-T01', title: 'Invented first step' }],
  });
  assert.deepEqual(o.repo, [
    { value: '', label: 'All' },
    { value: 'alpha', label: 'alpha', hint: '🚦 Alpha' },
    { value: 'beta', label: 'beta' },
  ]);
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
