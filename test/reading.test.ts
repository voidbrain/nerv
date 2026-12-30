import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diskOf, observe, notObserved, sayObserved } from '../src/reading.ts';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const MIN = 60_000;
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * MIN).toISOString();

test('a reading carries its value, source, time and base', () => {
  const r = observe(7, { source: 'sampler', base: 'main', at: at(1), limitMs: 15 * MIN }, NOW);
  assert.deepEqual(r, { state: 'read', value: 7, source: 'sampler', base: 'main', at: at(1) });
});

test('one older than its limit says so and is never plainly read', () => {
  const r = observe(7, { source: 'sampler', base: 'main', at: at(20), limitMs: 15 * MIN }, NOW);
  assert.equal(r.state, 'old');
  assert.equal(r.base, 'main');
  assert.match(sayObserved(r), /main/);
  assert.match(sayObserved(r), /old|older/);
});

test('not read is its own state, never 0', () => {
  for (const value of [null, undefined, Number.NaN]) {
    const r = observe(value, { source: 'sampler', base: 'main', at: at(1), limitMs: 15 * MIN }, NOW);
    assert.equal(r.state, 'not-read');
    assert.equal('value' in r, false);
  }
  assert.equal(notObserved('no answer', { source: 'sampler', base: 'b' }).state, 'not-read');
});

test('a reading with no time or an unreadable one is not read', () => {
  assert.equal(observe(5, { source: 's', base: 'b', at: 'nope', limitMs: MIN }, NOW).state, 'not-read');
});

test('two bases, one gives no disk space: each says whose it is', () => {
  const main = diskOf({ at: at(2), free: 50 * 1024 ** 3 }, 'main', NOW);
  const other = diskOf({ at: at(2), free: null }, 'other', NOW);
  assert.equal(main.state, 'read');
  assert.equal(main.base, 'main');
  assert.equal(other.state, 'not-read');
  assert.equal(other.base, 'other');
  assert.match(sayObserved(other), /other/);
  assert.doesNotMatch(sayObserved(other), /main/);
});

test('a disk reading older than its limit is old, and none at all is not read', () => {
  assert.equal(diskOf({ at: at(60), free: 1 }, 'main', NOW).state, 'old');
  assert.equal(diskOf(undefined, 'main', NOW).state, 'not-read');
});
