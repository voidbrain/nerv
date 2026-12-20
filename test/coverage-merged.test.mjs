// @ts-check
// B-486-T02: a baseline refresh measures coverage the way CI does (the same shards, merged), or the baseline sits above
// CI's figure and fails every PR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ALONE, SHARDS } from '../tools/coverage-merged.mjs';

test('npm run coverage runs the merged shards, not one unsharded run', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  assert.equal(scripts.coverage, 'node tools/coverage-merged.mjs');
});

test('the refresh deals the same shards as the tests-shard job in CI', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.ok(
    ci.includes(
      `shard: \${{ fromJSON(needs.plan.outputs.full == 'true' && '[${[...Array(SHARDS).keys()].map((i) => i + 1).join(', ')}]'`,
    ),
  );
  assert.ok(ci.includes(`node tools/test-shard.mjs \${{ matrix.shard }} ${SHARDS} test:coverage --alone=${ALONE}`));
});
