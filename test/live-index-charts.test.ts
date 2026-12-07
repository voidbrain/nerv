// F-149-T01: the chart figures the live index card draws, derived from the coordinator's work_graph answer.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursLeftTree, jobCategoryOf, liveIndexCharts, macroAreaOf, summaryCharts } from '../src/live-index-charts.ts';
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

test('F-164-T95: summaryCharts switches metric (steps/hours) and breakdown (status/category/area) with 5 shared macro-areas', () => {
  const step = (
    id: string,
    area: string,
    state: WorkGraphNode['state'],
    hours: number,
    extra: Partial<WorkGraphNode> = {},
  ) =>
    ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1]!.slice(0, 5),
      kind: 'step',
      state,
      area,
      lane: 'agent',
      ownerKind: null,
      remainingHours: hours,
      agentHours: hours,
      ownerHours: 0,
      ...extra,
    }) as WorkGraphNode;

  const nodes = [
    step('bricks:F-010-T01', 'components', 'available', 3),
    step('nerv:B-005-T01', 'security', 'blocked', 1.5),
    step('grover:F-020-T01', 'probes', 'locked', 2, {
      ownerKind: 'decision',
      lane: 'owner',
      ownerHours: 2,
      agentHours: 0,
    }),
    step('nerv:F-030-T01', 'workshop-and-planning', 'available', 4),
    step('gauntlet-protocol:F-001-T01', 'evals', 'done', 5),
  ];

  assert.equal(macroAreaOf('bricks', 'components'), 'ui-bricks');
  assert.equal(macroAreaOf('nerv', 'security'), 'ops-security');
  assert.equal(macroAreaOf('grover', 'probes'), 'domain-hardware');
  assert.equal(macroAreaOf('nerv', 'workshop-and-planning'), 'index-planning');
  assert.equal(macroAreaOf('gauntlet-protocol', 'evals'), 'agents-models');
  assert.equal(jobCategoryOf(nodes[0]!), 'feature');
  assert.equal(jobCategoryOf(nodes[1]!), 'bug');
  assert.equal(jobCategoryOf(nodes[2]!), 'owner');

  const hoursByStatus = summaryCharts(nodes, { metric: 'hours', breakdown: 'status' });
  assert.deepEqual(hoursByStatus.donut, [
    { key: 'available', value: 7 },
    { key: 'blocked', value: 1.5 },
    { key: 'locked', value: 2 },
  ]);

  const stepsByCategory = summaryCharts(nodes, { metric: 'steps', breakdown: 'category' });
  assert.deepEqual(stepsByCategory.donut, [
    { key: 'feature', value: 3 },
    { key: 'bug', value: 1 },
    { key: 'owner', value: 1 },
  ]);

  const hoursByArea = summaryCharts(nodes, { metric: 'hours', breakdown: 'area' });
  assert.deepEqual(hoursByArea.donut, [
    { key: 'ui-bricks', value: 3 },
    { key: 'ops-security', value: 1.5 },
    { key: 'domain-hardware', value: 2 },
    { key: 'index-planning', value: 4 },
  ]);

  const areaTree = hoursLeftTree(
    nodes,
    {
      solution: 'Solution',
      project: (r) => r,
      area: (_r, a) => a,
      macroArea: (m) => `macro:${m}`,
    },
    { metric: 'hours', breakdown: 'area' },
  );
  assert.deepEqual(
    areaTree?.children?.map((c) => c.label),
    ['macro:ui-bricks', 'macro:ops-security', 'macro:domain-hardware', 'macro:index-planning'],
  );
  assert.equal(areaTree?.children?.[0]?.tone, 'violet');
});
