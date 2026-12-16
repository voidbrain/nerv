// @ts-check
// B-419: a browser test starts the real server, whose header usage rings read the harness work-usage store. Without
// isolation that store is this machine's own (~/.local/state/project-harness/work-usage): on a Mac with snapshots the
// rings appear in every dashboard axe pass and the tests fail there but pass in CI. The browser fixture points it at
// an empty throwaway folder; a test that wants rings passes its own `usageStore`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import './fixtures/browser.mjs';
import { workUsageStore } from '../src/usage-allowance.ts';

test('B-419: the browser fixture points the usage store at an empty throwaway folder', () => {
  const store = realpathSync(workUsageStore());
  assert.ok(!store.startsWith(homedir() + '/.local'), `not the machine's own store: ${store}`);
  assert.ok(store.startsWith(realpathSync(tmpdir())), `a throwaway folder: ${store}`);
  assert.deepEqual(readdirSync(store), [], 'empty: no allowance snapshots');
});
