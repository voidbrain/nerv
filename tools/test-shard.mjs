// @ts-check
// B-444-T02: run one shard of the test:windows-ci script: the same options, a stable part of its files.
// node --test-shard deals the sorted files by index, which put test/gauntlet-ledger.test.mjs and test/gauntlet.test.mjs
// (about 5 minutes each on Windows) on one shard, side by side; B-165's test in the first runs the second again in a
// child, and with three copies of the heaviest file on the runner that child overran its 280 s limit. The slowest
// files are dealt first, one per shard, so they never share one; the rest follow by index.
// Usage: node tools/test-shard.mjs <shard> <total>
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Slowest first (Windows CI, 2026-12-17): gauntlet-ledger 328 s, gauntlet 296 s, publish-views 107 s. */
export const SLOWEST = ['test/gauntlet-ledger.test.mjs', 'test/gauntlet.test.mjs', 'test/publish-views.test.mjs'];

/**
 * The node arguments for shard `shard` (1-based) of `total`: the script's options, then that shard's files.
 * @param {string} script
 * @param {number} shard
 * @param {number} total
 * @returns {string[]}
 */
export function shardArgs(script, shard, total) {
  const words = script.split(' ');
  if (words[0] !== 'node' || !(shard >= 1 && shard <= total)) throw new Error(`Cannot shard ${shard}/${total}`);
  const first = words.findIndex((word) => word.includes('*'));
  const files = [...new Set(globSync(words.slice(first)).map((file) => file.replaceAll('\\', '/')))].sort();
  const slow = SLOWEST.filter((file) => files.includes(file));
  const dealt = [...slow, ...files.filter((file) => !slow.includes(file))];
  return [...words.slice(1, first), ...dealt.filter((_, i) => i % total === shard - 1)];
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const script = JSON.parse(readFileSync('package.json', 'utf8')).scripts['test:windows-ci'];
  const args = shardArgs(script, Number(process.argv[2]), Number(process.argv[3]));
  process.exit(spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1);
}
