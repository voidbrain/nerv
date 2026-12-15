import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { treeRows } from '../web/src/work-graph-tree.ts';

// F-197-T01 (requirement changed, owner 2026-12-10: the Tree lists all open work, not one goal's prerequisites; F-164-T07's
// critical-path tree is replaced): project › area › record › step in queue order, folded by default, a folded row with
// its open steps and hours left; the critical path marked on its rows; done steps fold to "✓ n done". Invented data.
type N = {
  id: string;
  repo: string;
  area: string;
  parent: string;
  state: string;
  onCriticalPath: boolean;
  remainingHours: number | null;
};
const n = (id: string, extra: Partial<N> = {}): N => ({
  id,
  repo: id.split(':')[0]!,
  area: 'core',
  parent: id.split(':')[1]!.slice(0, 5),
  state: 'available',
  onCriticalPath: false,
  remainingHours: 1,
  ...extra,
});
const NODES = [
  n('alpha:F-001-T01', { onCriticalPath: true, remainingHours: 2 }),
  n('alpha:F-001-T02', { state: 'done' }),
  n('alpha:F-002-T01', { area: 'docs', remainingHours: 3 }),
  n('beta:F-010-T01', { state: 'done' }),
];
const RANK = new Map(
  ['beta:F-010-T01', 'alpha:F-001-T01', 'alpha:F-002-T01', 'alpha:F-001-T02'].map((id, i) => [id, i]),
);
const shape = (rows: ReturnType<typeof treeRows<N>>) =>
  rows.map((r) =>
    r.kind === 'group'
      ? `${r.depth}:${r.level}:${r.name}:${r.open}/${r.done}:${r.hours}h${r.critical ? ':critical' : ''}${r.expanded ? ':open' : ''}`
      : r.kind === 'done'
        ? `${r.depth}:done:${r.count}${r.expanded ? ':open' : ''}`
        : `${r.depth}:step:${r.node.id}${r.critical ? ':critical' : ''}`,
  );

describe('F-197-T01 tree', () => {
  it('folds every project by default, in queue order, with open steps and hours left; a done project too', () => {
    assert.deepEqual(shape(treeRows(NODES, RANK, new Set())), [
      '0:project:beta:0/1:0h',
      '0:project:alpha:2/1:5h:critical',
    ]);
  });

  it('opens a project to its areas, an area to its records, a record to its open steps and its done ones folded', () => {
    const open = new Set(['p:alpha', 'a:alpha:core', 'r:alpha:core:F-001']);
    assert.deepEqual(shape(treeRows(NODES, RANK, open)), [
      '0:project:beta:0/1:0h',
      '0:project:alpha:2/1:5h:critical:open',
      '1:area:core:1/1:2h:critical:open',
      '2:record:F-001:1/1:2h:critical:open',
      '3:step:alpha:F-001-T01:critical',
      '3:done:1',
      '1:area:docs:1/0:3h',
    ]);
    const done = treeRows(NODES, RANK, new Set([...open, 'd:alpha:core:F-001']));
    assert.deepEqual(shape(done).slice(5, 7), ['3:done:1:open', '4:step:alpha:F-001-T02']);
  });

  it('gives each row a key the toggles read', () => {
    const rows = treeRows(NODES, RANK, new Set(['p:alpha', 'a:alpha:core', 'r:alpha:core:F-001']));
    assert.deepEqual(
      rows.map((r) => r.key),
      [
        'p:beta',
        'p:alpha',
        'a:alpha:core',
        'r:alpha:core:F-001',
        'alpha:F-001-T01',
        'd:alpha:core:F-001',
        'a:alpha:docs',
      ],
    );
  });
});

// F-198-T03 (owner 2026-12-09): the Tree can start from the macro-areas: macro-area › project › area › record › step; a
// step with none under "unmapped". Invented data.
describe('F-198-T03 tree by macro-area', () => {
  const M = [
    { ...n('alpha:F-001-T01', { remainingHours: 2 }), macroArea: 'ui-bricks' },
    { ...n('beta:F-010-T01'), macroArea: 'ui-bricks' },
    { ...n('alpha:F-002-T01', { area: 'docs' }), macroArea: null },
  ];
  const rank = new Map(M.map((x, i) => [x.id, i]));
  it('folds every macro-area first, then opens one to its projects, areas, records and steps', () => {
    assert.deepEqual(shape(treeRows(M, rank, new Set(), 'macro')), [
      '0:macro:ui-bricks:2/0:3h',
      '0:macro:unmapped:1/0:1h',
    ]);
    const open = new Set([
      'm:ui-bricks',
      'p:alpha:@ui-bricks',
      'a:alpha:core:@ui-bricks',
      'r:alpha:core:F-001:@ui-bricks',
    ]);
    const rows = treeRows(M, rank, open, 'macro');
    assert.deepEqual(shape(rows), [
      '0:macro:ui-bricks:2/0:3h:open',
      '1:project:alpha:1/0:2h:open',
      '2:area:core:1/0:2h:open',
      '3:record:F-001:1/0:2h:open',
      '4:step:alpha:F-001-T01',
      '1:project:beta:1/0:1h',
      '0:macro:unmapped:1/0:1h',
    ]);
    // The same project under two macro-areas opens on its own in each.
    assert.equal(rows.filter((r) => r.key.startsWith('p:alpha')).length, 1);
  });
});
