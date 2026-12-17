import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// B-198: the Windows CI job runs the same suite as `npm test`, two files at a time. The script must never drift from
// `test` in anything but that flag, or the Windows job would stop proving what the other jobs prove.
test('B-198: test:windows-ci is npm test with --test-concurrency=2 and nothing else', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.ok(scripts['test:windows-ci'], 'the Windows CI script exists');
  assert.equal(scripts['test:windows-ci'], scripts.test!.replace('node --test ', 'node --test --test-concurrency=2 '));
  // B-444-T01, requirement changed on purpose: CI runs this script in three shards, adding only the shard flag.
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.ok(
    ci.includes(
      `run: |\n          node -e "const s = require('./package.json').scripts['test:windows-ci'].replace('node --test ', 'node --test --test-shard=\${{ matrix.shard }}/3 '); process.exit(require('node:child_process').spawnSync(s, { shell: true, stdio: 'inherit' }).status ?? 1)"`,
    ),
    'each Windows shard runs test:windows-ci with --test-shard=<shard>/3, in cmd.exe as npm run does',
  );
  assert.match(ci, /shard: \$\{\{ fromJSON\(needs\.plan\.outputs\.full == 'true' && '\[1, 2, 3\]' \|\| '\[1\]'\) \}\}/);
});
