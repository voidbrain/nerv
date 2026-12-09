// B-265: a claim whose lease has expired is no longer work in progress. inProgress (and so the step state and the
// Kanban column) follows the same rule as the being-worked-on marker, so the two always agree. Neutral invented data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inProgress } from '../src/live-index.ts';
import { stepState } from '../src/step-state.ts';
import { workingMarker } from '../src/working-marker.ts';
import { kanbanColumn } from '../web/src/work-graph-layout.ts';

const now = new Date('2026-12-07T09:00:00Z');
const claimed = (expires: string | null) => ({
  id: 'alpha:F-001-T03',
  state: 'available' as const,
  status: 'planned',
  prs: [],
  claim: { owner: 'agent-a', branch: 'feat/x', since: '2026-12-07T08:00:00Z', expires },
});

test('B-265: an expired claim is not in progress; the Kanban, the step state and the marker agree', () => {
  for (const [expires, live] of [
    ['2026-12-07T08:30:00Z', false],
    ['2026-12-07T10:00:00Z', true],
    [null, true],
  ] as const) {
    const n = claimed(expires);
    assert.equal(workingMarker(n, [], now) !== null, live, `marker, lease ${expires}`);
    assert.equal(inProgress(n, new Set(), now), live, `inProgress, lease ${expires}`);
    assert.equal(stepState(n, new Set(), now) === 'progress', live, `step state, lease ${expires}`);
    assert.equal(kanbanColumn(n, new Set(), now) === 'progress', live, `Kanban, lease ${expires}`);
  }
});
