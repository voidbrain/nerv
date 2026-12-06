// F-149-T01: the chart figures the live index card draws, derived from the coordinator's work_graph answer.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursLeftTree, liveIndexCharts } from '../src/live-index-charts.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const node = (
  id: string,
  repo: string,
  parent: string | null,
  kind: 'step' | 'record',
  state: WorkGraphNode['state'],
) => ({ id, repo, parent, kind, state }) as WorkGraphNode;

test('records by state: a record takes its steps’ state (blocked, then available, then locked, done when all are)', () => {
  const charts = liveIndexCharts([
    node('alpha:F-001-T01', 'alpha', 'F-001', 'step', 'done'),
    node('alpha:F-001-T02', 'alpha', 'F-001', 'step', 'done'),
    node('alpha:F-002-T01', 'alpha', 'F-002', 'step', 'locked'),
    node('alpha:F-002-T02', 'alpha', 'F-002', 'step', 'available'),
    node('beta:F-001-T01', 'beta', 'F-001', 'step', 'available'),
    node('beta:F-001-T02', 'beta', 'F-001', 'step', 'blocked'),
    node('beta:F-009', 'beta', null, 'record', 'available'),
  ]);
  assert.deepEqual(charts.records, [
    { state: 'available', value: 2 },
    { state: 'blocked', value: 1 },
    { state: 'done', value: 1 },
  ]);
});

test('steps by repository and state: one value per repository for each state present, records left out', () => {
  const charts = liveIndexCharts([
    node('beta:F-001-T01', 'beta', 'F-001', 'step', 'available'),
    node('alpha:F-001-T01', 'alpha', 'F-001', 'step', 'done'),
    node('alpha:F-001-T02', 'alpha', 'F-001', 'step', 'available'),
    node('alpha:F-001-T03', 'alpha', 'F-001', 'step', 'available'),
    node('beta:F-009', 'beta', null, 'record', 'blocked'),
  ]);
  assert.deepEqual(charts.repos, ['alpha', 'beta']);
  assert.deepEqual(charts.steps, [
    { state: 'available', values: [2, 1] },
    { state: 'done', values: [1, 0] },
  ]);
});

test('an empty graph gives empty charts', () => {
  assert.deepEqual(liveIndexCharts([]), { records: [], repos: [], steps: [] });
});

test('F-149-T04: hours left as a tree, solution → project → area → record; done work and zero hours left out', () => {
  const step = (id: string, area: string, state: WorkGraphNode['state'], hours: number | null) =>
    ({
      id,
      repo: id.split(':')[0],
      parent: id.split(':')[1]!.slice(0, 5),
      kind: 'step',
      state,
      area,
      remainingHours: hours,
    }) as WorkGraphNode;
  const tree = hoursLeftTree(
    [
      step('beta:F-001-T01', 'docs', 'available', 2),
      step('alpha:F-002-T01', 'core', 'available', 1.5),
      step('alpha:F-002-T02', 'core', 'locked', 0.25),
      step('alpha:F-001-T01', 'core', 'blocked', 1),
      step('alpha:F-003-T01', 'ui', 'done', 4),
      step('alpha:F-004-T01', 'ui', 'available', null),
      {
        id: 'alpha:B-009',
        repo: 'alpha',
        parent: null,
        kind: 'record',
        state: 'available',
        area: 'ui',
        remainingHours: 3,
      } as WorkGraphNode,
    ],
    { solution: 'Solution', project: (repo) => repo.toUpperCase(), area: (repo, area) => `${area} of ${repo}` },
  );
  assert.deepEqual(tree, {
    label: 'Solution',
    children: [
      {
        label: 'ALPHA',
        children: [
          {
            label: 'core of alpha',
            children: [
              { label: 'F-001', value: 1 },
              { label: 'F-002', value: 1.75 },
            ],
          },
          { label: 'ui of alpha', children: [{ label: 'B-009', value: 3 }] },
        ],
      },
      { label: 'BETA', children: [{ label: 'docs of beta', children: [{ label: 'F-001', value: 2 }] }] },
    ],
  });
  assert.equal(
    hoursLeftTree([step('alpha:F-003-T01', 'ui', 'done', 4)], { solution: 'S', project: String, area: String }),
    null,
  );
});
