// @ts-check
// F-245-T06: a rule that nothing checks is refused.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkOf, compare, notes, rules, unchecked } from '../tools/rules-checked.mjs';

const scripts = { 'check:ui-own': 'x' };

test('a rule names a script, a test or a tool that exists; one that does not exist is no check', () => {
  assert.equal(checkOf('Take parts from Bricks (`npm run check:ui-own`)', scripts), 'check:ui-own');
  assert.equal(checkOf('Take parts from Bricks (test/ui-own.test.mjs)', scripts), 'test/ui-own.test.mjs');
  assert.equal(checkOf('Take parts from Bricks (`npm run check:gone`, test/gone.test.ts)', scripts), null);
  assert.equal(checkOf('Always take parts from Bricks', scripts), null);
});

test('a new rule without a check is refused, also one that goes on over two lines', () => {
  const text = '# Note\n\n- Old rule\n- New rule,\n  on two lines\n\n```\n- not a rule\n```\n';
  assert.deepEqual(rules(text), ['Old rule', 'New rule, on two lines']);
  assert.deepEqual(compare(unchecked(new Map([['a.md', text]]), scripts), ['a.md: Old rule']).added, [
    'a.md: New rule, on two lines',
  ]);
});

test('no rule is without a check beyond tools/rules-unchecked.json, which only gets shorter', () => {
  const now = unchecked(notes(), JSON.parse(readFileSync('package.json', 'utf8')).scripts);
  assert.deepEqual(compare(now, JSON.parse(readFileSync('tools/rules-unchecked.json', 'utf8'))), {
    added: [],
    gone: [],
  });
});
