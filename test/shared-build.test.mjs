// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { watchSharedBuild } from './fixtures/shared-build.mjs';

// B-127: the browser tests serve the checkout's production build (dist/web/browser). The gauntlet tests that need the
// build missing, present or ignored used to rename or create that folder in place, so a browser test running in the
// same `node --test` got the server's 404 {"error":"Not found."} page and timed out. They must leave it untouched.
// B-568-T03: each is watched where it runs, in test/gauntlet.test.mjs. This file used to run them a second time in a
// child process, which took 58 to 129 s on Windows against a limit of 120 s.
test('B-127: the gauntlet build-requirement tests run under the watch on the shared browser build', () => {
  const source = readFileSync('test/gauntlet.test.mjs', 'utf8');
  for (const name of [
    'B-059: browser case refuses a missing build without writing failed evidence',
    'B-059: browser case still executes when the required build exists',
    'F-074-T10: identity-bound ledger coverage detects source, model, runtime and scenario changes',
  ]) {
    const [, after = ''] = source.split(`'${name}'`);
    assert.match(
      after.slice(0, 120),
      /^,\s*(SLOW_HOST,\s*)?async \(t\) => \{\s*t\.after\(watchSharedBuild\(\)\);/,
      name,
    );
  }
});

for (const [what, built, change] of /** @type {[string, boolean, (browser: string) => void][]} */ ([
  [
    'moves the build away and back',
    true,
    (browser) => {
      renameSync(browser, browser + '-away');
      renameSync(browser + '-away', browser);
    },
  ],
  ['removes the build', true, (browser) => rmSync(browser, { recursive: true })],
  ['creates a build', false, (browser) => mkdirSync(browser)],
  [
    'creates a build and removes it',
    false,
    (browser) => {
      mkdirSync(browser);
      rmSync(browser, { recursive: true });
    },
  ],
  ['leaves the build alone', true, (browser) => writeFileSync(browser + '-of-its-own', '')],
]))
  test(`B-568-T03: the watch ${what === 'leaves the build alone' ? 'passes' : 'fails'} a test that ${what}`, async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-shared-build-'));
    const browser = join(root, 'dist/web/browser');
    mkdirSync(built ? browser : join(root, 'dist/web'), { recursive: true });
    try {
      await delay(500); // the system may still report the folders made above
      const untouched = watchSharedBuild(root);
      await delay(100);
      change(browser);
      if (what === 'leaves the build alone') await untouched();
      else await assert.rejects(untouched(), /shared build folder/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
