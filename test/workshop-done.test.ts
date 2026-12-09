// F-164-T66: the Done section of the Workshop's side column: the steps closed or implemented in the last 7 days,
// newest first, from the days the index serves (coordinator:F-033-T28, T29). Neutral invented data.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { doneLane } from '../src/workshop-areas.ts';

const graph = (nodes: Record<string, unknown>[]) =>
  readWorkGraphAnswer({
    version: 1,
    nodes: nodes.map((n) => ({ repo: String(n.id).split(':')[0], kind: 'step', title: `Invented ${n.id}`, ...n })),
    edges: [],
  }).nodes;

it('reads the days a step was implemented and closed; anything else is null', () => {
  const [a, b] = graph([
    { id: 'alpha:F-001-T01', implementedOn: '2026-12-01', closedOn: '2026-12-03' },
    { id: 'alpha:F-001-T02', implementedOn: 'yesterday', closedOn: 7 },
  ]);
  assert.deepEqual([a!.implementedOn, a!.closedOn], ['2026-12-01', '2026-12-03']);
  assert.deepEqual([b!.implementedOn, b!.closedOn], [null, null]);
});

it('lists the steps closed or implemented in the last 7 days, newest first; implemented ones wait to be verified', () => {
  const nodes = graph([
    { id: 'alpha:F-001-T01', state: 'done', status: 'closed', closedOn: '2026-12-03' },
    { id: 'beta:F-002-T01', state: 'available', status: 'implemented', implementedOn: '2026-12-05' },
    { id: 'alpha:F-001-T03', state: 'done', status: 'closed', closedOn: '2026-11-28' },
    { id: 'alpha:F-001-T04', state: 'done', status: 'closed', closedOn: '2026-11-29' },
    { id: 'alpha:F-001-T05', state: 'available', status: 'planned' },
    { id: 'alpha:F-001', kind: 'record', state: 'done', closedOn: '2026-12-04' },
  ]);
  assert.deepEqual(
    doneLane(nodes, '2026-12-05').map((n) => [n.id, n.day, n.verify]),
    [
      ['beta:F-002-T01', '2026-12-05', true],
      ['alpha:F-001-T01', '2026-12-03', false],
      ['alpha:F-001-T04', '2026-11-29', false],
    ],
  );
});
