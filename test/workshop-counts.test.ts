// F-164-T49: the Workshop's counter line: total steps and remaining hours, then those the filters and the area pick
// leave, then the selection; steps to verify are counted apart, never as work to start. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { workshopCounts } from '../src/workshop-counts.ts';

const step = (id: string, hours: number | null, state = 'available', status = 'planned') => ({
  id,
  state,
  status,
  remainingHours: hours,
});
const all = [
  step('a:F-001-T01', 2),
  step('a:F-001-T02', 1.5),
  step('a:F-001-T03', null),
  step('a:F-001-T04', 4, 'available', 'implemented'),
  step('a:F-001-T05', 3, 'done', 'closed'),
];

describe('F-164-T49 workshopCounts', () => {
  it('counts open work and its remaining hours, to-verify apart, done never', () => {
    assert.deepEqual(workshopCounts(all, all, null), {
      total: { steps: 3, hours: 3.5, verify: 1 },
      shown: { steps: 3, hours: 3.5, verify: 1 },
      selected: null,
    });
  });

  it('shows what the filters leave, and the selection when there is one', () => {
    const shown = all.slice(0, 2);
    assert.deepEqual(workshopCounts(all, shown, ['a:F-001-T02']), {
      total: { steps: 3, hours: 3.5, verify: 1 },
      shown: { steps: 2, hours: 3.5, verify: 0 },
      selected: { steps: 1, hours: 1.5, verify: 0 },
    });
    assert.deepEqual(workshopCounts(all, shown, ['a:F-001-T04']).selected, { steps: 0, hours: 0, verify: 1 });
    assert.equal(workshopCounts(all, shown, []).selected, null);
  });

  it('rounds hours to a tenth', () => {
    const odd = [step('a:F-002-T01', 0.1), step('a:F-002-T02', 0.2)];
    assert.equal(workshopCounts(odd, odd, null).total.hours, 0.3);
  });
});
