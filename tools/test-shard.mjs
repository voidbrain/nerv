// @ts-check
// B-444-T02: run one shard of the test:windows-ci script: the same options, a stable part of its files.
// node --test-shard deals the sorted files by index, which put test/gauntlet-ledger.test.mjs and test/gauntlet.test.mjs
// (then about 5 minutes each on Windows) on one shard, side by side; B-165's test in the first runs the second again in a
// child, and with three copies of the heaviest file on the runner that child overran its 280 s limit. The listed files
// are dealt first, in order, so the first three never share a shard; every file goes to the shard with the least time.
// B-486-T01: the Linux test shards run the test:coverage script the same way: its `node --test` command, quotes
// removed (no shell runs it), with the reporters' folders created first.
// An --alone file gets a shard of its own (the first shards, in the order given); the others are dealt over the rest.
// B-486-T01: on Linux, B-165's child Gauntlet run in test/gauntlet-ledger.test.mjs (280 s bound) starved when that file
// shared three workers with process-spawning files (CI run 50635926019), so it ran alone there until B-444-T14 made that
// run short; no job uses --alone now, it stays to set a file apart again.
// Usage: node tools/test-shard.mjs <shard> <total> [script, default test:windows-ci] [--alone=<file>]…
import { spawnSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Seconds of the slow files, about 15 s or more on Windows CI: medians of nine passing runs of 2026-12-23, corrected
 * where they were clearly off; the others are from run 51191254247 (2026-12-22). Dealt in this order; the first three
 * never share a shard. The two Gauntlet files stay first although B-444-T14 made them short (358 and 475 s before,
 * run 51425326791 after): B-165's test runs the second again in a child, so they stay apart.
 * B-568-T02: dealing the other files by index left the shards at 1268, 1447 and 735 s.
 * @type {Record<string, number>}
 */
const SECONDS = {
  'test/gauntlet-ledger.test.mjs': 44,
  'test/gauntlet.test.mjs': 32,
  'test/coding-job.test.ts': 178,
  'test/publish-views.test.mjs': 116,
  'test/misato.test.ts': 70,
  'test/coding-job-history.test.ts': 51,
  'test/worker-link-heartbeat.test.ts': 47,
  'test/telegram.test.ts': 46,
  'test/coding-job-pr-proposal.test.ts': 36,
  'test/mcp.test.ts': 36,
  'test/solution-order.test.ts': 35,
  'test/coding-job-view.test.ts': 35,
  'test/root-migration.test.ts': 33,
  'test/coordinator-partition.test.ts': 32,
  'test/worker-link-admission.test.ts': 32,
  'test/store-open-busy.test.ts': 32,
  'test/b523-job-procedures.test.ts': 27,
  'test/model-setup.test.ts': 27,
  'test/config-write-race.test.ts': 27,
  'test/watch-runtime.test.ts': 26,
  'test/modules.test.ts': 26,
  'test/coordinator-shipping.test.ts': 26,
  'test/kaji.test.ts': 25,
  'test/blueprints-module.test.ts': 25,
  'test/mcp-token.test.ts': 24,
  'test/worker-link.test.ts': 24,
  'test/gate-unknown-outcome.test.ts': 23,
  'test/design-doc-owner-check.test.ts': 23,
  'test/queue-store.test.ts': 23,
  'test/coding-job-timeout.test.ts': 23,
  'test/placement-campaign.test.ts': 23,
  'test/clarification.test.ts': 21,
  'test/local-answer.test.ts': 20,
  'test/kaji-run.test.ts': 20,
  'test/process-queue-full.test.ts': 19,
  'test/queue-closing-join.test.ts': 18,
  'test/coding-job-runner.test.ts': 18,
  'test/change-explain.test.ts': 18,
  'test/mcp-remote.test.ts': 18,
  'test/worker-link-exit.test.ts': 17,
  'test/resume.test.ts': 17,
  'test/one-channel.test.ts': 17,
  'test/quick-commands.test.ts': 17,
  'test/runtime-exit.test.ts': 16,
  'test/windows-service-lifecycle.test.ts': 16,
  'test/work-graph.test.ts': 16,
  'test/backlog-built-views.test.mjs': 16,
  'test/area-edit.test.ts': 15,
  'test/instrumentality.test.ts': 15,
  'test/pilots.test.ts': 12,
  'test/ledger.test.ts': 11,
};
export const SLOWEST = Object.keys(SECONDS).slice(0, 3);
/** A file's seconds: as listed, or the mean of all the others. @param {string} file */
export const secondsOf = (file) => SECONDS[file] ?? 2.1;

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
  const slow = Object.keys(SECONDS).filter((file) => rest.includes(file));
  const shards = Array.from({ length: total - alone.length }, () => ({ seconds: 0, files: /** @type {string[]} */ ([]) }));
  // Each file goes to the shard with the least time so far.
  for (const file of [...slow, ...rest.filter((file) => !slow.includes(file))]) {
    const least = shards.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.seconds += secondsOf(file);
    least.files.push(file);
  }
  return [...options, ...(shards[shard - alone.length - 1]?.files ?? [])];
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
