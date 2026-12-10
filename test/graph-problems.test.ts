// F-187-T01: the Workshop's graph problems, grouped, each saying what it means and who acts. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupProblems } from '../src/graph-problems.ts';

test('F-187-T01: a repository the index could not read is one line, its references folded into it', () => {
  const groups = groupProblems([
    { kind: 'unreadable-repository', repo: 'beta', message: 'beta: docs/work/tasks/F-001-T01.json is not valid JSON' },
    { kind: 'unknown-reference', repo: 'alpha', from: 'alpha:F-001-T01', target: 'beta:F-002-T01', message: 'x' },
    { kind: 'unknown-reference', repo: 'alpha', from: 'alpha:F-001-T02', target: 'beta:F-002-T03', message: 'y' },
  ]);
  assert.deepEqual(groups, [
    {
      kind: 'unreadable-repository',
      subject: 'beta',
      detail: 'docs/work/tasks/F-001-T01.json is not valid JSON',
      count: 2,
      who: 'agent',
    },
  ]);
});

test('F-187-T01: unknown references grouped by the repository they point into; records and cycles one line each', () => {
  const groups = groupProblems([
    { kind: 'unknown-reference', repo: 'alpha', from: 'alpha:F-001-T01', target: 'gamma:F-009-T01', message: 'x' },
    { kind: 'unknown-reference', repo: 'alpha', from: 'alpha:F-001-T02', target: 'gamma:F-009-T02', message: 'y' },
    {
      kind: 'unreadable-record',
      repo: 'alpha',
      target: 'alpha:F-003',
      message: 'alpha:F-003 could not be read: no title',
    },
    { kind: 'cycle', nodes: ['alpha:F-004-T01', 'alpha:F-004-T02'], message: 'Dependency cycle: …' },
    { kind: 'something-new', message: 'a kind NERV does not know yet' },
  ]);
  assert.deepEqual(groups, [
    { kind: 'unknown-reference', subject: 'gamma', detail: 'gamma:F-009-T01, gamma:F-009-T02', count: 2, who: 'agent' },
    { kind: 'unreadable-record', subject: 'alpha:F-003', detail: 'no title', count: 1, who: 'agent' },
    { kind: 'cycle', subject: 'alpha:F-004-T01 → alpha:F-004-T02', detail: '', count: 1, who: 'agent' },
    { kind: 'something-new', subject: '', detail: 'a kind NERV does not know yet', count: 1, who: 'unknown' },
  ]);
});

test('F-187-T01: a long list of references names the first five', () => {
  const refs = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    kind: 'unknown-reference',
    from: `alpha:F-001-T0${n}`,
    target: `gamma:F-009-T0${n}`,
    message: '',
  }));
  const [g] = groupProblems(refs);
  assert.equal(g!.count, 7);
  assert.equal(g!.detail, 'gamma:F-009-T01, gamma:F-009-T02, gamma:F-009-T03, gamma:F-009-T04, gamma:F-009-T05, …');
});
