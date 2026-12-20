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

test('B-486-T01: merged LCOV takes, per line, the branches and functions of the one shard that covered most; lines from all shards', () => {
  const files = parseLcov(mergeLcov([shard1, shard2]));
  assert.deepEqual(files['src/a.ts'], {
    path: 'src/a.ts',
    LF: 4,
    LH: 4,
    FNF: 2,
    FNH: 2,
    // line 1: shard 1's list (one branch, taken); line 5: shard 2's (one, taken); line 6: only shard 2 listed two, one taken
    BRF: 4,
    BRH: 3,
  });
  assert.deepEqual(files['src/b.ts'], { path: 'src/b.ts', LF: 2, LH: 1, FNF: 1, FNH: 1, BRF: 0, BRH: 0 });
  assert.equal(Object.keys(files).length, 2);
});

// B-486-T01 review (#2188): requirement changed on purpose, a line's branch and function counts are one shard's, never
// added position by position across shards; line counts still add up, keyed by line number.
test("B-486-T01: merging one LCOV keeps its totals; line counts add up, branch and function counts are one shard's", () => {
  assert.deepEqual(parseLcov(mergeLcov([shard2])), parseLcov(shard2));
  const merged = mergeLcov([shard1, shard2, shard1]);
  assert.match(merged, /^DA:1,6$/m);
  assert.match(merged, /^FNDA:3,one$/m);
  assert.match(merged, /^BRDA:1,0,0,3$/m);
});

/** One source file's record with the given BRDA counts on line 119 and DA counts. */
const record = (/** @type {number[]} */ branches, /** @type {[number, number][]} */ lines) =>
  [
    'TN:',
    'SF:src/p.ts',
    'FNF:0',
    'FNH:0',
    ...branches.map((count, i) => `BRDA:119,${i},0,${count}`),
    `BRF:${branches.length}`,
    `BRH:${branches.filter((count) => count > 0).length}`,
    ...lines.map(([at, count]) => `DA:${at},${count}`),
    `LH:${lines.filter(([, count]) => count > 0).length}`,
    `LF:${lines.length}`,
    'end_of_record',
    '',
  ].join('\n');

// #2188 review: V8 does not order a line's branches the same way in every shard. src/process-client.ts:119 was [124, 0]
// unsharded, [111, 0] in shard 1 and [0, 13] in shard 3; adding by position gave [111, 13], a branch no test took as hit.
test('B-486-T01: a line whose branches two shards list in a different order never counts more branches hit than one shard did', () => {
  const merged = mergeLcov([record([111, 0], [[119, 111]]), record([0, 13], [[119, 13]])]);
  assert.deepEqual(parseLcov(merged)['src/p.ts'], { path: 'src/p.ts', LF: 1, LH: 1, FNF: 0, FNH: 0, BRF: 2, BRH: 1 });
  // ties on branches hit go to the longest list
  const longer = parseLcov(mergeLcov([record([5], []), record([0, 7, 0], [])]))['src/p.ts'];
  assert.deepEqual([longer?.BRF, longer?.BRH], [3, 1]);
});

// Lines are keyed by their number, whatever order a shard lists them in: a line counts once, hit when a shard ran it,
// and a line no shard ran stays unhit.
test('B-486-T01: merged line counts are keyed by line number: each line once, hit only when a shard ran it', () => {
  const merged = mergeLcov([
    record(
      [],
      [
        [3, 0],
        [1, 2],
        [2, 0],
      ],
    ),
    record(
      [],
      [
        [1, 0],
        [2, 0],
        [3, 4],
      ],
    ),
  ]);
  assert.deepEqual(parseLcov(merged)['src/p.ts'], { path: 'src/p.ts', LF: 3, LH: 2, FNF: 0, FNH: 0, BRF: 0, BRH: 0 });
  assert.match(merged, /^DA:1,2\nDA:2,0\nDA:3,4$/m);
});
