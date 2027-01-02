// @ts-check
/**
 * F-256-T43: every rule and procedure that has an answer names the role that answers for it, by the id of src/keeper-roles.ts;
 * one with no role, or a role the table does not know, is refused. A rule a person judges is judged by words that role holds.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ROLES } from '../src/keeper-roles.ts';

const file = JSON.parse(readFileSync(new URL('../docs/rules-enforced.json', import.meta.url), 'utf8'));
const answers = [...Object.entries(file.rules), ...Object.entries(file.procedures)];
const ids = new Set(ROLES.map((r) => r.id));

test('every answer that is a rule or an open step names a role the table knows', () => {
  const bad = answers
    .filter(([, a]) => a.by !== 'text')
    .filter(([, a]) => typeof a.role !== 'string' || !ids.has(a.role))
    .map(([id, a]) => `${id}: ${a.role ?? 'no role'}`);
  assert.deepEqual(bad, []);
});

test('a text that asks nothing has no role', () => {
  assert.deepEqual(
    answers.filter(([, a]) => a.by === 'text' && a.role !== undefined).map(([id]) => id),
    [],
  );
});

test('a rule a person judges is judged by words its role holds', () => {
  const bad = answers
    .filter(([, a]) => a.by === 'judgement')
    .filter(([, a]) => !ROLES.find((r) => r.id === a.role)?.judges?.includes(a.who))
    .map(([id, a]) => `${id}: ${a.who} is not judged by ${a.role}`);
  assert.deepEqual(bad, []);
});
