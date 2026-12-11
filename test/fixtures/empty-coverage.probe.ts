// B-219-T02: leaves an empty V8 coverage file in the coverage folder of the `node --test --experimental-test-coverage`
// run that started it, as a process killed between opening and writing its coverage file does. Node's test runner then
// fails the run ("coverage file is empty") with no test failing. Run by test/coverage-guard.test.ts.
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function leaveEmptyCoverageFile(pid: number) {
  writeFileSync(join(process.env.NODE_V8_COVERAGE!, `coverage-${pid}-${Date.now()}-0.json`), '');
}

test('a process that is gone left it', () => {
  const env = { ...process.env, NODE_V8_COVERAGE: undefined };
  const gone = spawnSync(process.execPath, ['-e', ''], { env }).pid!;
  leaveEmptyCoverageFile(gone);
});

test('a process still running is writing it', () => {
  // The test runner that started this file is still running when the file ends.
  leaveEmptyCoverageFile(process.ppid);
});
