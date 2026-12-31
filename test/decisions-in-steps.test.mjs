// @ts-check
// F-256-T86: check:work refuses a closed step whose approved decision stands only in its text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepDecisions } from '../tools/check-step-decisions.mjs';

const step = (id, acceptance, status = 'closed') => ({ id, status, category: 'code', acceptance });

test('F-256-T86: a closed step with a dated decision and no official page is named with its sentence', () => {
  const found = stepDecisions([
    step('F-900-T01', ['Owner 2030-01-02: "always list orders by date"', 'A test passes']),
    step('F-900-T02', [
      'Owner 2030-01-02: "always list orders by date"',
      'Stands in docs/decisions/standing-decisions.md',
    ]),
    step('F-900-T03', ['Owner 2030-01-02: "always list orders by date" (shown in the Summary, 2030-01-03)']),
    step('F-900-T04', ['Owner 2030-01-02: "always list orders by date"'], 'planned'),
    step('F-900-T05', ['A test passes']),
    step('F-900-T06', ['Owner 2030-01-02: "always list orders by date"', 'Records it in docs/work/notes/F-900/x.md']),
  ]);
  assert.equal(found.length, 2);
  assert.match(found[0], /^F-900-T01: Owner 2030-01-02: "always list orders by date"/);
  assert.match(found[1], /^F-900-T06: /);
});
