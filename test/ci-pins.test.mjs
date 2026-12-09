// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('NERV CI, CodeQL and maintenance share the reviewed action release/commit pins', () => {
  const pins = JSON.parse(readFileSync('.harness.json', 'utf8')).ciActionPins;
  const seen = new Set();
  for (const file of [
    '.github/workflows/ci.yml',
    '.github/workflows/codeql.yml',
    '.github/workflows/maintenance.yml',
  ]) {
    const source = readFileSync(file, 'utf8');
    const uses = [...source.matchAll(/^\s+(?:- )?uses: ([^\n]+)$/gm)];
    assert.ok(uses.length > 0, file);
    for (const [, value] of uses) {
      const match = /^([^@ ]+)@([a-f0-9]{40}) # (v[\d.]+)$/.exec(value);
      assert.ok(match, file + ': use a full reviewed SHA with its release comment');
      // A sub-action (github/codeql-action/init) is pinned through its repository (github/codeql-action).
      const [, path, sha, release] = match;
      const action = path.split('/').slice(0, 2).join('/');
      assert.deepEqual({ sha, release }, pins[action], file + ': ' + action);
      seen.add(action);
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(pins).sort(), 'the manifest contains only actions the workflows use');
});

// B-272: on 2026-12-08 and 2026-12-09 GitHub cancelled about one queued macos-15 job in three after 15 minutes without a
// runner, so ready PRs waited for hours. The macOS job runs on macos-26 instead (macos-14 is
// retired: GitHub cancels its jobs as "not supported"); NervMenuBar needs Swift 5.9 and macOS 14 or later.
test('the native macOS job runs on the macos-26 runner pool (B-272)', () => {
  const job =
    readFileSync('.github/workflows/ci.yml', 'utf8')
      .split(/^ {2}native-macos:$/m)[1]
      ?.split(/^ {2}\S/m)[0] ?? '';
  assert.match(job, /^ {4}runs-on: macos-26$/m);
});
