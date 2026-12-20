// @ts-check
// B-444-T02: run one shard of the test:windows-ci script: the same options, a stable part of its files.
// node --test-shard deals the sorted files by index, which put test/gauntlet-ledger.test.mjs and test/gauntlet.test.mjs
// (about 5 minutes each on Windows) on one shard, side by side; B-165's test in the first runs the second again in a
// child, and with three copies of the heaviest file on the runner that child overran its 280 s limit. The slowest
// files are dealt first, one per shard, so they never share one; the rest follow by index.
// B-486-T01: the Linux tests job runs the test:coverage script the same way: its `node --test` command, quotes
// removed (no shell runs it), with the reporters' folders created first.
// An --alone file gets a shard of its own (the first shards, in the order given); the others are dealt over the rest.
// B-486-T01: on Linux, B-165's child Gauntlet run in test/gauntlet-ledger.test.mjs (280 s bound) starved when that file
// shared three workers with process-spawning files (CI run 50635926019), so it runs alone there.
// Usage: node tools/test-shard.mjs <shard> <total> [script, default test:windows-ci] [--alone=<file>]…
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Slowest first (Windows CI, 2026-12-17): gauntlet-ledger 328 s, gauntlet 296 s, publish-views 107 s. */
export const SLOWEST = ['test/gauntlet-ledger.test.mjs', 'test/gauntlet.test.mjs', 'test/publish-views.test.mjs'];

/**
 * The node arguments for shard `shard` (1-based) of `total`: the options of the script's `node --test` command, then
 * that shard's files.
 * @param {string} script
 * @param {number} shard
 * @param {number} total
 * @param {string[]} [alone] files that each run on a shard of their own, the first ones
 * @returns {string[]}
 */
export function shardArgs(script, shard, total, alone = []) {
  const command = script.split(' && ').find((part) => part.startsWith('node --test ')) ?? '';
  const words = command.split(' ').map((word) => word.replaceAll("'", ''));
  if (words[0] !== 'node' || !(shard >= 1 && shard <= total) || alone.length >= total)
    throw new Error(`Cannot shard ${shard}/${total}`);
  const first = words.findIndex((word) => !word.startsWith('-') && word.includes('*'));
  const files = [...new Set(globSync(words.slice(first)).map((file) => file.replaceAll('\\', '/')))].sort();
  const options = words.slice(1, first);
  if (shard <= alone.length) return [...options, alone[shard - 1]];
  const rest = files.filter((file) => !alone.includes(file));
  const slow = SLOWEST.filter((file) => rest.includes(file));
  const dealt = [...slow, ...rest.filter((file) => !slow.includes(file))];
  const shards = total - alone.length;
  return [...options, ...dealt.filter((_, i) => i % shards === shard - alone.length - 1)];
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const [shard, total, name = 'test:windows-ci'] = process.argv.slice(2).filter((arg) => !arg.startsWith('--alone='));
  const alone = process.argv.filter((arg) => arg.startsWith('--alone=')).map((arg) => arg.slice('--alone='.length));
  const script = JSON.parse(readFileSync('package.json', 'utf8')).scripts[name];
  const args = shardArgs(script, Number(shard), Number(total), alone);
  for (const arg of args)
    if (arg.startsWith('--test-reporter-destination=') && !/=std(out|err)$/.test(arg))
      mkdirSync(dirname(arg.slice(arg.indexOf('=') + 1)), { recursive: true });
  process.exit(spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1);
}
