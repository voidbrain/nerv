// F-149-T01: the chart figures the live index card draws, derived from the coordinator's work_graph answer.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursLeftTree, liveIndexCharts, summaryCharts } from '../src/live-index-charts.ts';
import { readWorkGraphAnswer, type WorkGraphNode } from '../src/live-index.ts';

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

test('F-184-T06: summaryCharts reads step category and coordinator macroArea without keyword guessing', () => {
  const parsed = readWorkGraphAnswer({
    version: 1,
    nodes: [
      {
        id: 'bricks:F-010-T01',
        repo: 'bricks',
        stepId: 'F-010-T01',
        parent: 'F-010',
        kind: 'step',
        title: 'Build card',
        state: 'available',
        area: 'components',
        macroArea: 'ui-bricks',
        category: 'code',
        remainingHours: 3,
      },
      {
        id: 'nerv:B-005-T01',
        repo: 'nerv',
        stepId: 'B-005-T01',
        parent: 'B-005',
        kind: 'step',
        title: 'Write docs',
        state: 'blocked',
        area: 'security',
        macroArea: 'ops-security',
        category: 'docs',
        remainingHours: 1.5,
      },
      {
        id: 'grover:F-020-T01',
        repo: 'grover',
        stepId: 'F-020-T01',
        parent: 'F-020',
        kind: 'step',
        title: 'Check probe',
        state: 'locked',
        area: 'probes',
        macroArea: 'domain-hardware',
        category: 'owner-check',
        remainingHours: 2,
      },
      {
        id: 'nerv:F-030-T01',
        repo: 'nerv',
        stepId: 'F-030-T01',
        parent: 'F-030',
        kind: 'step',
        title: 'Unset category and macroArea',
        state: 'available',
        area: 'workshop-and-planning',
        macroArea: null,
        category: null,
        remainingHours: 4,
      },
      {
        id: 'gauntlet-protocol:F-001-T01',
        repo: 'gauntlet-protocol',
        stepId: 'F-001-T01',
        parent: 'F-001',
        kind: 'step',
        title: 'Done eval',
        state: 'done',
        area: 'evals',
        macroArea: 'agents-models',
        category: 'evaluation',
        remainingHours: 5,
      },
    ],
    edges: [],
  });
  const nodes = parsed.nodes;

  assert.equal(nodes[0]?.macroArea, 'ui-bricks');
  assert.equal(nodes[3]?.macroArea, null);

  const hoursByStatus = summaryCharts(nodes, { metric: 'hours', breakdown: 'status' });
  assert.deepEqual(hoursByStatus.donut, [
    { key: 'available', value: 7 },
    { key: 'blocked', value: 1.5 },
    { key: 'locked', value: 2 },
  ]);

  const stepsByCategory = summaryCharts(nodes, { metric: 'steps', breakdown: 'category' });
  assert.deepEqual(stepsByCategory.donut, [
    { key: 'code', value: 1 },
    { key: 'docs', value: 1 },
    { key: 'evaluation', value: 1 },
    { key: 'owner-check', value: 1 },
    { key: 'none', value: 1 },
  ]);

  const hoursByArea = summaryCharts(nodes, { metric: 'hours', breakdown: 'area' });
  assert.deepEqual(hoursByArea.donut, [
    { key: 'ui-bricks', value: 3 },
    { key: 'ops-security', value: 1.5 },
    { key: 'domain-hardware', value: 2 },
    { key: 'unmapped', value: 4 },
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
    ['macro:ui-bricks', 'macro:ops-security', 'macro:domain-hardware', 'macro:unmapped'],
  );
  assert.equal(areaTree?.children?.[0]?.tone, 'violet');
});

test('F-166-T29: with the history, a done step counts by its actual hours (else its estimate) in the hours charts', () => {
  const step = (id: string, state: WorkGraphNode['state'], extra: Partial<WorkGraphNode>) =>
    ({
      id,
      repo: 'alpha',
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      state,
      area: 'core',
      ...extra,
    }) as WorkGraphNode;
  const nodes = [
    step('alpha:F-001-T01', 'done', { remainingHours: 0, actualHours: 1.5, agentHours: 3 }),
    step('alpha:F-001-T02', 'done', { remainingHours: 0, actualHours: null, agentHours: 2 }),
    step('alpha:F-002-T01', 'available', { remainingHours: 4 }),
  ];
  const names = { solution: 'S', project: String, area: String };
  // Open (the default): hours left only, a done step weighs nothing.
  assert.deepEqual(summaryCharts(nodes, { metric: 'hours', breakdown: 'status' }).donut, [
    { key: 'available', value: 4 },
  ]);
  assert.deepEqual(summaryCharts(nodes, { metric: 'hours', breakdown: 'status', history: true }).donut, [
    { key: 'available', value: 4 },
    { key: 'done', value: 3.5 },
  ]);
  assert.deepEqual(hoursLeftTree(nodes, names, { history: true })?.children?.[0]?.children?.[0]?.children, [
    { label: 'F-001', value: 3.5 },
    { label: 'F-002', value: 4 },
  ]);
  assert.deepEqual(
    // F-198-T02 (requirement changed on purpose): macro-area › project › area › record, one ring more.
    hoursLeftTree(nodes, names, { breakdown: 'area', history: true })?.children?.[0]?.children?.[0]?.children?.[0]
      ?.children,
    [
      { label: 'F-001', value: 3.5 },
      { label: 'F-002', value: 4 },
    ],
  );
});
