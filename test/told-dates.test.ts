import assert from 'node:assert/strict';
import test from 'node:test';
import { movedDates } from '../src/told-dates.ts';

const told = [{ subject: 'release', date: '2026-01-10' }];

test('a date told and moved gives one message with its reason', () => {
  const r = movedDates(told, [{ subject: 'release', date: '2026-01-17', reason: 'the review found a fault' }]);
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0]!.subject, 'release');
  assert.match(r.messages[0]!.message, /2026-01-10/);
  assert.match(r.messages[0]!.message, /2026-01-17/);
  assert.match(r.messages[0]!.message, /the review found a fault/);
});

test('a second look at the same date gives none', () => {
  const now = [{ subject: 'release', date: '2026-01-17', reason: 'the review found a fault' }];
  const first = movedDates(told, now);
  assert.equal(movedDates(first.told, now).messages.length, 0);
});

test('a date that did not move gives none', () => {
  assert.equal(movedDates(told, [{ subject: 'release', date: '2026-01-10', reason: 'same' }]).messages.length, 0);
});

test('a date never told gives none', () => {
  const r = movedDates(told, [{ subject: 'other', date: '2026-02-01', reason: 'planned' }]);
  assert.equal(r.messages.length, 0);
  assert.deepEqual(r.told, told);
});

test('a move without a reason is still told, saying so', () => {
  const r = movedDates(told, [{ subject: 'release', date: '2026-01-17', reason: '  ' }]);
  assert.equal(r.messages.length, 1);
  assert.match(r.messages[0]!.message, /no reason/i);
});
