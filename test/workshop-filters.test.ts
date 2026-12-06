// F-164-T62: the Workshop's Project, Lane, Area and Goal filters as type-to-search options, each with its description
// as the hint (a project's label, an area's scope, a goal's title). Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { filterOptions } from '../src/workshop-filters.ts';

it('gives each filter its options with the description as the hint, "all" first', () => {
  const o = filterOptions({
    all: 'All',
    noGoal: 'No goal',
    facets: { repos: ['alpha', 'beta'], lanes: ['agent', 'owner'], areas: ['core', 'docs'] },
    repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    areas: [
      { repo: 'alpha', id: 'core', title: 'Core engine' },
      { repo: 'beta', id: 'core', title: 'Core rules' },
      { repo: 'beta', id: 'docs', title: 'docs' },
    ],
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
  assert.deepEqual(o.area, [
    { value: '', label: 'All' },
    // B-234: an area by its names, its ID only when it has none.
    { value: 'core', label: 'Core engine · Core rules' },
    { value: 'docs', label: 'docs' },
  ]);
  assert.deepEqual(o.goal, [
    { value: '', label: 'No goal' },
    { value: 'alpha:F-001-T01', label: 'alpha:F-001-T01', hint: 'Invented first step' },
  ]);
});
