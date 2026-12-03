import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { newlyRanked, unrankedRecords, type RankInput } from '../src/workshop-order.ts';

// B-197: the Order tab listed every unranked step (865 in the live solution) as a wall of rows above the ranked list,
// done ones included, and offered no way to rank them. Neutral invented graph.
const n = (
  id: string,
  state = 'available',
  remainingHours: number | null = 1,
): RankInput & { remainingHours: number | null } => ({
  id,
  repo: id.slice(0, id.indexOf(':')),
  parent: /-T\d+$/.test(id) ? id.replace(/-T\d+$/, '') : null,
  state,
  dependsOn: [],
  remainingHours,
});

describe('B-197 unranked records are grouped, open only, and rankable', () => {
  it('groups unranked steps by record, leaves out done steps and done records, counts steps and hours', () => {
    const nodes = [
      n('alpha:F-001-T01'),
      n('alpha:F-001-T02', 'done'),
      n('alpha:F-001-T03', 'blocked', 2),
      n('beta:F-005-T01', 'done'),
      n('beta:B-007'),
      n('gamma:F-002-T01'),
    ];
    assert.deepEqual(unrankedRecords(nodes, ['gamma:F-002']), [
      { ref: 'alpha:F-001', steps: 2, hours: 3 },
      { ref: 'beta:B-007', steps: 1, hours: 1 },
    ]);
  });

  it('names the records a draft ranks that the committed order does not have', () => {
    assert.deepEqual(newlyRanked(['a:F-001', 'b:F-002', 'a:F-003'], ['a:F-001', 'a:F-003']), ['b:F-002']);
    assert.deepEqual(newlyRanked(['a:F-003', 'a:F-001'], ['a:F-001', 'a:F-003']), []);
  });
});
