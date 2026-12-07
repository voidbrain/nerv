// B-221-T02: a browser test that evals/suite.json does not list never runs in CI, so a Workshop change could break it
// unseen (14 files were left out; four of them failed on main). Every test/*.browser.mjs is in a suite group, or named
// here with the record that brings it back.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { it } from 'node:test';

/** Failing on main and not yet in CI: B-256 fixes each and moves it into a group. */
const AWAITING_FIX: Readonly<Record<string, string>> = {
  'sortable-order.browser.mjs': 'B-256',
  'workshop-filters.browser.mjs': 'B-256',
  'workshop-list.browser.mjs': 'B-256',
  'workshop-notes.browser.mjs': 'B-256',
  'workshop-top.browser.mjs': 'B-256',
  'workshop-summary-gaps.browser.mjs': 'B-256',
  'workshop-summary-launch.browser.mjs': 'B-256',
  'workshop-summary-result.browser.mjs': 'B-256',
};

it('every browser test runs in CI: evals/suite.json lists it, or it awaits a named fix', () => {
  const suite = JSON.parse(readFileSync('evals/suite.json', 'utf8')) as { groups: { files: string[] }[] };
  const listed = new Set(suite.groups.flatMap((g) => g.files));
  const files = readdirSync('test').filter((f) => f.endsWith('.browser.mjs'));
  const missing = files.filter((f) => !listed.has(`test/${f}`) && !(f in AWAITING_FIX));
  assert.deepEqual(missing, [], 'add each to a browser group in evals/suite.json');
  const stale = Object.keys(AWAITING_FIX).filter((f) => listed.has(`test/${f}`) || !files.includes(f));
  assert.deepEqual(stale, [], 'listed in the suite or gone: remove it from AWAITING_FIX');
});
