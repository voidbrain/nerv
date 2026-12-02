// F-149-T01: the chart figures the live index card draws, derived from the coordinator's work_graph answer.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveIndexCharts } from '../src/live-index-charts.ts';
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
