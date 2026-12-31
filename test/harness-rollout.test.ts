import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planRollout } from '../src/harness-rollout.ts';

test('one new version and three projects give three orders', () => {
  const orders = planRollout('2.0.0', [
    { project: 'alpha', version: '1.4.0' },
    { project: 'beta', version: '1.9.2' },
    { project: 'gamma', version: '0.3.0' },
  ]);
  assert.deepEqual(
    orders.map((o) => [o.project, o.from, o.to]),
    [
      ['alpha', '1.4.0', '2.0.0'],
      ['beta', '1.9.2', '2.0.0'],
      ['gamma', '0.3.0', '2.0.0'],
    ],
  );
});

test('a project that has the new version gets no order', () => {
  const orders = planRollout('2.0.0', [
    { project: 'alpha', version: '2.0.0' },
    { project: 'beta', version: '1.9.2' },
    { project: 'gamma', version: '2.1.0' },
  ]);
  assert.deepEqual(
    orders.map((o) => o.project),
    ['beta'],
  );
});

test('a project that does not use the harness, or whose version is unknown, gets no order', () => {
  assert.deepEqual(
    planRollout('2.0.0', [
      { project: 'alpha', version: null },
      { project: 'beta', version: undefined },
    ]),
    [],
  );
});
