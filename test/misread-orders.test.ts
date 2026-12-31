import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { misreadCases, parseMisreadSet, recordMisreadOrder, type MisreadSet } from '../src/misread-orders.ts';

const empty: MisreadSet = { schemaVersion: 1, id: 'misread-orders-v1', orders: [] };

test('an order written down with what he meant is a case of the set', () => {
  const set = recordMisreadOrder(empty, {
    id: 'm1',
    order: 'Put the lamp schedule back to the old one',
    meant: 'Restore the lamp schedule that was in force before yesterday',
    recordedAt: '2026-12-31T08:00:00.000Z',
  });
  const cases = misreadCases(set);
  assert.equal(cases.length, 1);
  assert.equal(cases[0]?.id, 'm1');
  assert.equal(cases[0]?.prompt, 'Put the lamp schedule back to the old one');
  assert.equal(cases[0]?.expected, 'Restore the lamp schedule that was in force before yesterday');
});

test('the same order recorded twice stays one case', () => {
  const entry = { id: 'm1', order: 'a', meant: 'b', recordedAt: '2026-12-31T08:00:00.000Z' };
  const set = recordMisreadOrder(recordMisreadOrder(empty, entry), entry);
  assert.equal(misreadCases(set).length, 1);
});

test('an order without what he meant is refused', () => {
  assert.throws(() =>
    recordMisreadOrder(empty, { id: 'm2', order: 'a', meant: '  ', recordedAt: '2026-12-31T08:00:00.000Z' }),
  );
  assert.throws(() =>
    recordMisreadOrder(empty, { id: 'm2', order: '', meant: 'b', recordedAt: '2026-12-31T08:00:00.000Z' }),
  );
});

test('a set with a malformed entry is refused', () => {
  assert.throws(() => parseMisreadSet({ schemaVersion: 1, id: 'x', orders: [{ id: 'm1', order: 'a' }] }));
  assert.throws(() => parseMisreadSet({ schemaVersion: 2, id: 'x', orders: [] }));
});

test('the committed set parses and every order is a case', () => {
  const set = parseMisreadSet(JSON.parse(readFileSync('evals/misread-orders-v1.json', 'utf8')));
  assert.ok(set.orders.length >= 1);
  assert.equal(misreadCases(set).length, set.orders.length);
});
