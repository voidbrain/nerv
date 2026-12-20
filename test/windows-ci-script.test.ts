import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
// @ts-expect-error a plain ES module tool without types
import { SLOWEST, shardArgs } from '../tools/test-shard.mjs';

// B-198: the Windows CI job runs the same suite as `npm test`, two files at a time. The script must never drift from
// `test` in anything but that flag, or the Windows job would stop proving what the other jobs prove.
test('B-198: test:windows-ci is npm test with --test-concurrency=2 and nothing else', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.ok(scripts['test:windows-ci'], 'the Windows CI script exists');
  assert.equal(scripts['test:windows-ci'], scripts.test!.replace('node --test ', 'node --test --test-concurrency=2 '));
  // B-444-T01/T02, requirement changed on purpose: CI runs this script in three shards through tools/test-shard.mjs.
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /run: node tools\/test-shard\.mjs \$\{\{ matrix\.shard \}\} 3\n/);
  assert.match(ci, /shard: \$\{\{ fromJSON\(needs\.plan\.outputs\.full == 'true' && '\[1, 2, 3\]' \|\| '\[1\]'\) \}\}/);
});

// B-444-T02: each shard keeps the script's options, the shards together run every file once, and the slowest files
// (both Gauntlet files: B-165's test runs the other in a child) never share a shard.
test('B-444-T02: test-shard deals every test:windows-ci file to exactly one shard, the slowest ones apart', () => {
  const script = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts[
    'test:windows-ci'
  ]!;
  const options = script.split(' ').filter((word, i) => i > 0 && !word.includes('*'));
  const all = globSync(['test/*.test.ts', 'test/*.test.mjs']).map((file) => file.replaceAll('\\', '/'));
  const shards = [1, 2, 3].map((shard) => shardArgs(script, shard, 3));
  for (const args of shards) assert.deepEqual(args.slice(0, options.length), options);
  const files = shards.flatMap((args) => args.slice(options.length));
  assert.deepEqual([...files].sort(), [...all].sort(), 'every file runs once');
  for (const [i, file] of SLOWEST.entries()) assert.ok(shards[i]!.includes(file), file + ' on shard ' + (i + 1));
  assert.ok(
    SLOWEST.every((file: string) => all.includes(file)),
    'the slowest files still exist',
  );
  assert.throws(() => shardArgs(script, 4, 3), /Cannot shard/);
  assert.throws(() => shardArgs(script, 0, 3), /Cannot shard/);
});

// B-486-T01: the Linux tests job shards test:coverage the same way: its node --test command (not the folder setup nor
// the summary after it), quotes removed because no shell runs it, every file once.
test('B-486-T01: test-shard deals every test:coverage file to exactly one shard with the coverage options', () => {
  const script = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts[
    'test:coverage'
  ]!;
  const all = globSync(['test/*.test.ts', 'test/*.test.mjs']).map((file) => file.replaceAll('\\', '/'));
  const shards = [1, 2, 3].map((shard) => shardArgs(script, shard, 3) as string[]);
  for (const args of shards) {
    assert.equal(args[0], '--test');
    assert.ok(args.includes('--experimental-test-coverage'));
    assert.ok(args.includes('--test-coverage-include=src/**'), 'the include glob without its shell quotes');
    assert.ok(args.includes('--test-reporter-destination=coverage/lcov.info'));
    assert.ok(!args.some((arg) => /lcov-summary|mkdirSync|&&/.test(arg)));
  }
  const files = shards.flatMap((args) =>
    args.filter((arg) => arg.startsWith('test/') && !arg.startsWith('test/fixtures/')),
  );
  assert.deepEqual([...files].sort(), [...all].sort(), 'every file runs once');
});
