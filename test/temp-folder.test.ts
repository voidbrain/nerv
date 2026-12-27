// B-596: what a test file leaves in the temporary folder goes when the file ends (test/fixtures/temp-folder.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProbe } from './fixtures/probe.ts';

test('B-596: a folder a test file forgets is gone when the file has ended', { timeout: 60_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-temp-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = await runProbe(join(import.meta.dirname, 'fixtures/leaves-folder.probe.ts'), 'leaves a folder', 45_000, {
    args: ['--import', './test/fixtures/exit-guard.ts'],
    // As a run starts outside any other: no folder of its own yet.
    env: { TMPDIR: root, TEMP: root, TMP: root, NERV_TEST_TEMP: '' },
  });
  assert.equal(run.code, 0, run.output);
  assert.match(run.output, /made .*nerv-left-/, 'the probe made its folder');
  assert.deepEqual(readdirSync(root), []);
});
