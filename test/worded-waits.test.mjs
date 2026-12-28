// @ts-check
// B-467-T07: check:work warns of the steps a queue leaves out for a wait that stands only in their words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wordedWaits } from '../tools/check-worded-waits.mjs';

const step = (id, acceptance, more = {}) => ({ id, status: 'planned', category: 'code', acceptance, ...more });

test('B-467-T07: each planned step that waits only in its words is named, with the reason of the freeze', () => {
  const found = wordedWaits([
    step('F-001-T01', ['Not before the River']),
    step('F-001-T02', ['Then a run with the real model']),
    step('F-001-T03', ['Pages open only through F-002, its host']),
    step('F-002-T01', ['Failing tests first']),
    step('F-001-T04', ['Not before the River'], { notBefore: '2030-01-01' }),
    step('F-001-T05', ['Not before the River'], { status: 'implemented' }),
    step('F-001-T06', ['Not before the River'], { effort: { ownerKind: 'decision' } }),
    step('F-001-T07', ['Pages open only through F-003, its host']),
    step('F-003-T01', ['Failing tests first'], { status: 'closed' }),
  ]);
  assert.deepEqual(
    found.map((line) => line.slice(0, 9)),
    ['F-001-T01', 'F-001-T02', 'F-001-T03'],
  );
  assert.match(found[0], /not to start yet/);
  assert.match(found[1], /real model/);
  assert.match(found[2], /only through another/);
});
