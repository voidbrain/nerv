// @ts-check
// B-486-T02: refresh the coverage baseline the way CI measures it. CI runs the suite as four shards and merges their LCOV
// (tools/lcov-merge.mjs); that merge is not exact (per file, branches and lines err both ways) and its total reads about
// 2.3 branch points below an unsharded run, so a baseline from an unsharded `npm run test:coverage` would sit above CI's
// figure by more than coverage.drop and fail every PR. This runs the same four shards one after another, merges them the
// same way, writes the summary and then the page and baseline (coverage-table.mjs --write).
// Keep SHARDS and ALONE equal to the tests-shard job in .github/workflows/ci.yml (test/lcov-merge.test.mjs checks it).
// Usage: node tools/coverage-merged.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SHARDS = 4;
export const ALONE = 'test/gauntlet-ledger.test.mjs';

/** @param {string[]} args */
function run(args) {
  const status = spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1;
  if (status !== 0) process.exit(status);
}

const direct = process.argv[1]?.endsWith('coverage-merged.mjs');
if (direct) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-coverage-'));
  try {
    mkdirSync('coverage', { recursive: true });
    /** @type {string[]} */
    const parts = [];
    for (let shard = 1; shard <= SHARDS; shard++) {
      run(['tools/test-shard.mjs', String(shard), String(SHARDS), 'test:coverage', `--alone=${ALONE}`]);
      const part = join(dir, `lcov-${shard}.info`);
      copyFileSync('coverage/lcov.info', part);
      parts.push(part);
    }
    run(['tools/lcov-merge.mjs', 'coverage/lcov.info', ...parts]);
    run(['tools/lcov-summary.mjs']);
    run(['tools/coverage-table.mjs', '--write']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
