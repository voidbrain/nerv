// F-256-T73: a fixed limit says what happens when it is reached, and is a finding at 80 %.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { limitFindings, refuseUnwordedLimits, type FixedLimit } from '../src/fixed-limits.ts';

const words = 'the oldest entry is dropped';
const limit = (over: Partial<FixedLimit> = {}): FixedLimit => ({
  name: 'inbox',
  max: 100,
  whenReached: words,
  ...over,
});

test('a limit without its words is refused', () => {
  assert.throws(() => refuseUnwordedLimits([limit({ whenReached: '' })]), /inbox.*what happens/);
  assert.throws(() => refuseUnwordedLimits([limit({ whenReached: '   ' })]), /inbox/);
  assert.doesNotThrow(() => refuseUnwordedLimits([limit()]));
});

test('a limit at 80 % is a finding, one below is not', () => {
  assert.deepEqual(limitFindings([limit()], { inbox: 79 }), []);
  const found = limitFindings([limit()], { inbox: 80 });
  assert.equal(found.length, 1);
  assert.match(found[0], /inbox/);
  assert.match(found[0], /80 of 100/);
  assert.match(found[0], new RegExp(words));
});

test('a limit that is reached is a finding too, and an unmeasured one is not', () => {
  assert.equal(limitFindings([limit()], { inbox: 100 }).length, 1);
  assert.deepEqual(limitFindings([limit()], {}), []);
});
