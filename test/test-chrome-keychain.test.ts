// B-366: every headless Chrome NERV starts uses a mock keychain, so macOS never asks the owner for one.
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

test('every headless Chrome launch passes the mock keychain flags', () => {
  const launches = files.filter(
    (f) => f !== 'test/test-chrome-keychain.test.ts' && /['"]--headless['"]/.test(readFileSync(f, 'utf8')),
  );
  assert.ok(launches.length >= 5, `found only ${launches.length} Chrome launches`);
  const missing = launches.filter((f) => {
    const s = readFileSync(f, 'utf8');
    return !s.includes("'--use-mock-keychain'") || !s.includes("'--password-store=basic'");
  });
  assert.deepEqual(missing, []);
});
