// B-606: on 2026-12-24 test/sortie-flow.browser.mjs passed and its process did not end: the exit guard said "held by
// standard streams only". The browser helper reads Chrome's stderr through a pipe, and a process that outlives Chrome
// keeps that pipe open. The stand-in for Chrome (test/fixtures/stand-in-chrome.mjs) leaves such a process behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProbe } from './fixtures/probe.ts';

const fixtures = join(import.meta.dirname, 'fixtures');
// Windows starts no script by its first line.
const skip = process.platform === 'win32';

async function run(name: string) {
  const pid = join(mkdtempSync(join(tmpdir(), 'nerv-held-')), 'pid');
  const probe = await runProbe(join(fixtures, 'held-pipe.probe.mjs'), name, 45_000, {
    args: ['--import', './test/fixtures/exit-guard.ts'],
    env: { NERV_EXIT_GUARD_MS: '2000', CHROME_BIN: join(fixtures, 'stand-in-chrome.mjs'), HELD_PID: pid },
  });
  const held = Number(readFileSync(pid, 'utf8'));
  process.kill(held); // Throws when it is gone: then nothing held the pipe and the test showed nothing.
  assert.match(probe.output, /# pass 1\b/, probe.output);
  return { ...probe, held };
}

test('B-606: a browser test ends although a process outlives Chrome', { skip, timeout: 60_000 }, async () => {
  const { code, output, held } = await run('uses the browser helper');
  assert.doesNotMatch(output, /still running/, output);
  assert.equal(code, 0, output);
  assert.match(output, /B-606: .*held-pipe\.probe\.mjs: a process outlived Chrome/, 'it is said, not hidden');
  if (process.platform === 'darwin') assert.match(output, new RegExp(`node \\(pid ${held}\\b`), output);
});

test('B-606: the exit guard names a pipe left open, and on a Mac who holds it', { skip, timeout: 60_000 }, async () => {
  const { code, output, held } = await run('leaves its pipe open');
  assert.match(output, /still running 2 s after its tests ended; held by .*1 pipe to another process/, output);
  assert.doesNotMatch(output, /standard streams only/);
  if (process.platform === 'darwin') assert.match(output, new RegExp(`node \\(pid ${held}\\b`), output);
  assert.notEqual(code, 0);
});

test('B-606: the exit guard names a single timer left open', { timeout: 60_000 }, async () => {
  const { code, output } = await runProbe(join(fixtures, 'held-pipe.probe.mjs'), 'leaves one timer', 45_000, {
    args: ['--import', './test/fixtures/exit-guard.ts'],
    env: { NERV_EXIT_GUARD_MS: '1000' },
  });
  assert.match(output, /still running 1 s after its tests ended; held by Timeout x1\. /, output);
  assert.notEqual(code, 0);
});
