import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// B-198: the Windows CI job runs the same suite as `npm test`, two files at a time. The script must never drift from
// `test` in anything but that flag, or the Windows job would stop proving what the other jobs prove.
test('B-198: test:windows-ci is npm test with --test-concurrency=2 and nothing else', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
  assert.ok(scripts['test:windows-ci'], 'the Windows CI script exists');
  assert.equal(scripts['test:windows-ci'], scripts.test!.replace('node --test ', 'node --test --test-concurrency=2 '));
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(ci, /run: npm run test:windows-ci/);
});
