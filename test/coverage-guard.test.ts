// B-219-T02: `npm run test:coverage` failed with no test failing ("Could not report code coverage ... coverage file is
// empty", runs 47409117291 and 48776693259). In run 48776693259 the empty file was written at 11:58:18 and still empty
// when the runner read it at 12:00:25: its process was killed (SIGKILL) between opening the file and writing it, not
// caught mid-write. Tests stop child processes with SIGKILL (a Runtime's after its 2 s grace, a hung probe's group),
// and every child of a coverage run writes its coverage there. The coverage guard, preloaded into each test file's
// process by test:coverage, removes such a file when its process is gone: it holds no coverage, as a process killed a
// moment earlier leaves no file at all. A file whose process still runs is kept, so a real failure still fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProbe } from './fixtures/probe.ts';

const probe = join(import.meta.dirname, 'fixtures', 'empty-coverage.probe.ts');
const EXIT_MS = 45_000;

async function coverageRun(name: string) {
  // Its own coverage folder: the inner run copies its files there, never into this run's.
  const folder = mkdtempSync(join(tmpdir(), 'nerv-b219-'));
  try {
    return await runProbe(probe, name, EXIT_MS, {
      args: ['--experimental-test-coverage', '--import', './test/fixtures/coverage-guard.ts'],
      env: { NODE_V8_COVERAGE: folder },
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test(
  'B-219-T02: an empty coverage file left by a killed process no longer fails the coverage run',
  { timeout: EXIT_MS + 15_000 },
  async () => {
    const run = await coverageRun('a process that is gone left it');
    assert.doesNotMatch(run.output, /coverage file is empty/, run.output);
    assert.match(
      run.output,
      /B-219: removed .*coverage-\d+-\d+-0\.json, empty, left by process \d+ that is gone/,
      run.output,
    );
    assert.equal(run.code, 0, run.output);
  },
);

test(
  'B-219-T02: an empty coverage file whose process still runs is kept, and fails the run',
  { timeout: EXIT_MS + 15_000 },
  async () => {
    const run = await coverageRun('a process still running is writing it');
    assert.match(run.output, /coverage file is empty/, run.output);
    assert.notEqual(run.code, 0, run.output);
  },
);

test('B-219-T02: test:coverage preloads the coverage guard', () => {
  const script = JSON.parse(readFileSync('package.json', 'utf8')).scripts['test:coverage'];
  assert.match(script, / --import \.\/test\/fixtures\/coverage-guard\.ts /);
});
