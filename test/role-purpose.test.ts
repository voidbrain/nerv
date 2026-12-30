import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES } from '../src/keeper-duties.ts';
import { rolePurpose, type PurposeFacts } from '../src/role-purpose.ts';
import { roleState, type LastDone } from '../src/role-times.ts';

const NOW = new Date('2026-12-31T12:00:00Z');
const role = (id: string) => ROLES.find((r) => r.id === id)!;
const FINE: PurposeFacts = {
  standingQueues: 0,
  greenPrAgeHours: 0,
  overtakenInOrder: 0,
  runningAgeHours: 1,
  waitingStepAgeHours: 1,
};
const onTime = (): LastDone => ({
  at: new Date(NOW.getTime() - 60_000).toISOString(),
  result: 'done',
  read: 1,
  unread: 0,
  found: 0,
  next: null,
  since: null,
});
const view = (id: string, facts: PurposeFacts) => {
  const r = { ...role(id), step: undefined };
  return rolePurpose(r, onTime(), facts, NOW);
};

test('F-256-T51: a role that ran on time with five standing queues is red', () => {
  const p = view('dispatcher', { ...FINE, standingQueues: 5 });
  assert.equal(p.state, 'filled', 'it ran on time');
  assert.equal(p.red, true);
  assert.equal(p.figure, 5);
  assert.equal(p.limit, 0);
});

test('F-256-T51: a role inside its limit is not red', () => {
  assert.equal(view('dispatcher', FINE).red, false);
});

test('F-256-T51: each purpose is red over its limit', () => {
  assert.equal(view('lander', { ...FINE, greenPrAgeHours: 9 }).red, true);
  assert.equal(view('planner', { ...FINE, overtakenInOrder: 1 }).red, true);
  assert.equal(view('updater', { ...FINE, runningAgeHours: 200 }).red, true);
  assert.equal(view('reviewer', { ...FINE, waitingStepAgeHours: 99 }).red, true);
});

test('F-256-T51: a role that did not run on time is red whatever its figure', () => {
  const r = { ...role('dispatcher'), step: undefined };
  const late = { ...onTime(), at: new Date(NOW.getTime() - 9_999 * 3_600_000).toISOString() };
  assert.equal(roleState(r, late, NOW), 'late');
  assert.equal(rolePurpose(r, late, FINE, NOW).red, true);
});

test('F-256-T51: a role without a purpose figure keeps its state and is not red when filled', () => {
  const p = view('project', { ...FINE, standingQueues: 5 });
  assert.equal(p.figure, null);
  assert.equal(p.red, false);
});
