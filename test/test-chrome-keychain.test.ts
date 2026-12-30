// B-366: every headless Chrome NERV starts uses a mock keychain, so macOS never asks the owner for one.
// B-559: and it does not copy itself. The installed Chrome on a Mac puts a copy, about 1,350 files, in the temporary folder
// at each start and removes it only when it closes by itself; a test ends it with a signal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['test', 'test/fixtures', 'tools'];
const files = roots.flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => /\.(mjs|ts|js)$/.test(f))
    .map((f) => join(dir, f)),
);

test('every headless Chrome launch passes the mock keychain flags and leaves no copy of itself', () => {
  const launches = files.filter(
    (f) => f !== 'test/test-chrome-keychain.test.ts' && /['"]--headless['"]/.test(readFileSync(f, 'utf8')),
  );
  // B-559-T05: browser tests go through test/fixtures/browser-start.ts, leaving it and tools/render-icons.mjs.
  assert.ok(launches.length >= 2, `found only ${launches.length} Chrome launches`);
  const missing = launches.filter((f) => {
    const s = readFileSync(f, 'utf8');
    return ['--use-mock-keychain', '--password-store=basic', '--disable-features=MacAppCodeSignClone'].some(
      (flag) => !s.includes(`'${flag}'`),
    );
  });
  assert.deepEqual(missing, []);
});
