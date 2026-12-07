// F-184-T04: one owner-step test (isOwnersStep) across Summary, Your turn, forecast, depStatus and areaHereCounts.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isOwnersStep, readWorkGraphAnswer } from '../src/live-index.ts';
import { forecast, measuredSpeed } from '../src/forecast.ts';
import { jobCategoryOf } from '../src/live-index-charts.ts';
import { yourTurn } from '../src/workshop-turn.ts';
import { summaryRows } from '../src/workshop-health.ts';
import { depStatus } from '../src/workshop-cards.ts';
import { areaHereCounts } from '../src/workshop-areas.ts';

describe('F-184-T04 isOwnersStep join across Summary, Your turn and forecast', () => {
  it('treats a category-only owner check as the owner step everywhere', () => {
    const { nodes } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Category-only owner check',
          state: 'available',
          ownerKind: null,
          category: 'owner-check',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          agentHours: 0,
          ownerHours: 0,
          dependsOn: [],
        },
        {
          id: 'alpha:F-001-T02',
          repo: 'alpha',
          stepId: 'F-001-T02',
          parent: 'F-001',
          kind: 'step',
          title: 'Agent step',
          state: 'available',
          ownerKind: null,
          category: 'code',
          areas: ['core'],
          area: 'core',
          remainingHours: 2,
          agentHours: 2,
          ownerHours: 0,
          dependsOn: [],
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    });
    const ownerStep = nodes[0]!;
    const agentStep = nodes[1]!;

    assert.equal(isOwnersStep(ownerStep), true);
    assert.equal(isOwnersStep(agentStep), false);

    // Summary: jobCategoryOf and summaryRows.ownerSteps
    assert.equal(jobCategoryOf(ownerStep), 'owner');
    assert.equal(jobCategoryOf(agentStep), 'feature');
    const rows = summaryRows([{ repo: 'alpha', harnessVersion: '12.2.0', lastAudit: null, reviews: [] }], [], nodes, [
      { id: 'alpha', emoji: '🚦', label: 'Alpha' },
    ]);
    assert.equal(rows[0]!.ownerSteps, 1);

    // Your turn
    const turn = yourTurn(nodes, ['alpha:F-001-T01', 'alpha:F-001-T02']);
    assert.deepEqual(
      turn.now.map((n) => n.id),
      ['alpha:F-001-T01'],
    );

    // Forecast
    const now = Date.parse('2026-12-07T09:00:00Z');
    const fc = forecast(nodes, { queues: 1, hoursPerDay: 4 }, measuredSpeed(nodes, now), now);
    const ownerBar = fc.items.find((b) => b.id === 'alpha:F-001-T01');
    const agentBar = fc.items.find((b) => b.id === 'alpha:F-001-T02');
    assert.equal(ownerBar?.lane, 'owner');
    assert.equal(agentBar?.lane, 'agent');

    // Dependency status and Areas panel Your turn count
    assert.equal(depStatus(ownerStep), 'owner');
    assert.equal(depStatus(agentStep), 'ready');
    const here = areaHereCounts(nodes, { todo: true, found: null, matches: () => true });
    assert.equal(here?.get('alpha:core'), 1);
  });
});
