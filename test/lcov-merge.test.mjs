// @ts-check
// B-486-T01: the Linux test shards each write LCOV; the tests job merges them into the one file a single run writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeLcov } from '../tools/lcov-merge.mjs';
import { parseLcov } from '../tools/lcov-summary.mjs';

// Shard 1 loaded a.ts and called only `one`; shard 2 loaded a.ts and b.ts and called `two`, whose inner branches only
// it lists. Neither listed c.ts.
const shard1 = [
  'TN:',
  'SF:src/a.ts',
  'FN:1,one',
  'FN:5,two',
  'FNDA:3,one',
  'FNDA:0,two',
  'FNF:2',
  'FNH:1',
  'BRDA:1,0,0,3',
  'BRDA:5,1,0,0',
  'BRF:2',
  'BRH:1',
  'DA:1,3',
  'DA:2,3',
  'DA:5,0',
  'DA:6,0',
  'LH:2',
  'LF:4',
  'end_of_record',
  '',
].join('\n');
const shard2 = [
  'TN:',
  'SF:src/a.ts',
  'FN:1,one',
  'FN:5,two',
  'FNDA:0,one',
  'FNDA:2,two',
  'FNF:2',
  'FNH:1',
  'BRDA:5,0,0,2',
  'BRDA:6,1,0,2',
  'BRDA:6,2,0,0',
  'BRF:3',
  'BRH:2',
  'DA:1,0',
  'DA:2,0',
  'DA:5,2',
  'DA:6,2',
  'LH:2',
  'LF:4',
  'end_of_record',
  'TN:',
  'SF:src/b.ts',
  'FN:1,anonymous_0',
  'FNDA:1,anonymous_0',
  'FNF:1',
  'FNH:1',
  'BRF:0',
  'BRH:0',
  'DA:1,1',
  'DA:2,0',
  'LH:1',
  'LF:2',
  'end_of_record',
  '',
].join('\n');

test('B-486-T01: merged LCOV counts a line, function or branch covered when any shard covered it', () => {
  const files = parseLcov(mergeLcov([shard1, shard2]));
  assert.deepEqual(files['src/a.ts'], {
    path: 'src/a.ts',
    LF: 4,
    LH: 4,
    FNF: 2,
    FNH: 2,
    // line 1: one branch (taken); line 5: one (taken by shard 2); line 6: two, only shard 2 listed them, one taken
    BRF: 4,
    BRH: 3,
  });
  assert.deepEqual(files['src/b.ts'], { path: 'src/b.ts', LF: 2, LH: 1, FNF: 1, FNH: 1, BRF: 0, BRH: 0 });
  assert.equal(Object.keys(files).length, 2);
});

test('B-486-T01: merging one LCOV keeps its totals, and the counts of a line add up across shards', () => {
  assert.deepEqual(parseLcov(mergeLcov([shard2])), parseLcov(shard2));
  const merged = mergeLcov([shard1, shard2, shard1]);
  assert.match(merged, /^DA:1,6$/m);
  assert.match(merged, /^FNDA:6,one$/m);
  assert.match(merged, /^BRDA:1,0,0,6$/m);
});
