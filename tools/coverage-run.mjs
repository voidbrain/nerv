// @ts-check
// B-486-T02: a coverage baseline refresh measures the way CI's check does. CI runs the suite as four shards, merges
// their LCOV (tools/lcov-merge.mjs) and reads the merged summary; the merge is not exact against one unsharded run
// (branches read about 2.3 points lower), so a baseline from one unsharded run would sit above CI by more than
// coverage.drop and fail every PR. This runs the same four shards one after another, merges them the same way and
// writes the summary and the table.
// Usage: node tools/coverage-run.mjs   (npm run coverage)
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Shard count: the same as the matrix in .github/workflows/ci.yml (tests-shard). */
const SHARDS = 4;
const tool = (/** @type {string} */ name) => fileURLToPath(new URL(name, import.meta.url));
/** @param {string[]} args */
const run = (args) => {
  const status = spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1;
  if (status !== 0) process.exit(status);
};

mkdirSync('coverage/shards', { recursive: true });
/** @type {string[]} */
const parts = [];
for (let shard = 1; shard <= SHARDS; shard++) {
  run([tool('test-shard.mjs'), String(shard), String(SHARDS), 'test:coverage']);
  const part = `coverage/shards/${shard}.info`;
  copyFileSync('coverage/lcov.info', part);
  parts.push(part);
}
run([tool('lcov-merge.mjs'), 'coverage/lcov.info', ...parts]);
run([tool('lcov-summary.mjs')]);
run([tool('coverage-table.mjs'), '--write']);
