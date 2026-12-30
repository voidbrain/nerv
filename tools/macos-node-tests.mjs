// B-157: the Node tests that skip on every runner but macOS (sandbox-exec, launchctl, the macOS desktop driver). The
// live service runs on macOS, so CI runs them on the native-macos job (native.yml, B-272), and a skip there is a
// failure: a skipped confinement test proves nothing. test/macos-node-tests.test.mjs keeps this list complete.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MACOS_NODE_TESTS, verdict } from './macos-node-list.mjs';

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  if (process.platform !== 'darwin') {
    console.error('macos-node-tests: run on macOS; these tests skip elsewhere');
    process.exit(1);
  }
  const run = spawnSync(
    process.execPath,
    [
      '--test',
      '--import',
      './test/fixtures/exit-guard.ts',
      '--import',
      './test/fixtures/sqlite-no-fsync.ts',
      '--test-timeout=120000',
      '--test-reporter=tap',
      ...MACOS_NODE_TESTS,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const tap = run.stdout + run.stderr;
  // Failures, skips and the summary only: the full TAP stream is long and says nothing on a pass.
  console.log(
    tap
      .split('\n')
      .filter((line) => /^(\s*not ok|.*# SKIP|# (tests|pass|fail|skipped|cancelled|duration_ms))/.test(line))
      .join('\n'),
  );
  const result = verdict(tap);
  if (!result.ok || run.status !== 0) {
    // The whole stream on a failure: the YAML block under each `not ok` says what failed and where.
    console.error(tap);
    console.error('macos-node-tests: ' + (result.ok ? 'node --test exited ' + run.status : result.why));
    // Not process.exit: it drops what a pipe has not taken yet, and that is where the failure is.
    process.exitCode = 1;
  } else console.log('macos-node-tests: ' + result.why);
}
