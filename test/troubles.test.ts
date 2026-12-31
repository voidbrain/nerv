// F-256-T58: what goes wrong is data beside the roles. A trouble without a role, or without what sees it or what ends it,
// is a hole: refused unless an open step is named. Neutral invented data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROLES } from '../src/keeper-roles.ts';
import { HISTORY, TROUBLES, troubleProblems, type Trouble } from '../src/troubles.ts';

const whole: Trouble = {
  id: 'queue-stands',
  what: 'A queue stands',
  role: 'dispatcher',
  seenBy: 'The stall watch',
  endedBy: 'The queue restarts',
};

test('a trouble with a role, what sees it and what ends it holds', () => {
  assert.deepEqual(troubleProblems([whole], ROLES), []);
});

test('a trouble without a role is refused', () => {
  const out = troubleProblems([{ ...whole, role: undefined }], ROLES);
  assert.ok(out.some((p) => p.startsWith('queue-stands:') && p.includes('no role')));
});

test('a trouble whose role does not exist is refused', () => {
  const out = troubleProblems([{ ...whole, role: 'nobody-at-all' }], ROLES);
  assert.ok(out.some((p) => p.includes('no role has it')));
});

test('a trouble without what sees it or what ends it is a hole that needs an open step', () => {
  const out = troubleProblems([{ ...whole, seenBy: undefined, endedBy: undefined }], ROLES);
  assert.ok(out.some((p) => p.includes('hole') && p.includes('no step')));
  assert.deepEqual(troubleProblems([{ ...whole, seenBy: undefined, steps: ['F-256-T50'] }], ROLES), []);
});

test('a hole whose steps are all finished or unknown is refused; one that is still open is enough', () => {
  const hole = { ...whole, endedBy: undefined };
  const steps = new Map([
    ['F-900-T01', 'closed'],
    ['F-900-T02', 'planned'],
  ]);
  const of = (...ids: string[]) => troubleProblems([{ ...hole, steps: ids }], ROLES, steps);
  assert.deepEqual(of('F-900-T01', 'F-900-T02'), []);
  assert.match(of('F-900-T01').join(), /no open step will fill it/);
  assert.match(of('F-900-T09').join(), /no open step will fill it/);
  // the backlog of another project is not read here: its step is not called finished
  assert.deepEqual(of('project-harness:F-900-T01'), []);
});

test('a trouble named twice is refused', () => {
  assert.ok(troubleProblems([whole, whole], ROLES).some((p) => p.includes('named twice')));
});

test('the real troubles and the history hold against the roles', () => {
  assert.ok(TROUBLES.length > 0);
  assert.ok(HISTORY.length > 0);
  assert.deepEqual(troubleProblems(TROUBLES, ROLES), []);
  assert.deepEqual(troubleProblems(HISTORY, ROLES), []);
});
