// B-382: a test that spawns detached fixture processes stopped them only in `finally`; when the test process itself was
// killed (Ctrl-C, a CI step limit, a spawnSync timeout) they ran on for hours. Each suite here is run, killed while its
// fixtures run, and the machine is checked for anything it left.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const supported = { skip: process.platform === 'win32', timeout: 90_000 };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Live (not zombie) processes whose command line names `root`. */
function under(root: string): { pid: number; args: string }[] {
  const ps = spawnSync('ps', ['-axo', 'pid=,stat=,args='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(ps.status, 0, ps.stderr);
  return ps.stdout.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m || m[2]!.startsWith('Z') || Number(m[1]) === process.pid || !m[3]!.includes(root)) return [];
    return [{ pid: Number(m[1]), args: m[3]! }];
  });
}

async function killedMidRun(file: string, fixture: RegExp) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-orphan-check-'));
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root, TMP: root, TEMP: root };
  delete env.NODE_TEST_CONTEXT;
  const run = spawn(process.execPath, ['--test', file], {
    cwd: join(import.meta.dirname, '..'),
    env,
    stdio: 'ignore',
    detached: true,
  });
  let left: { pid: number; args: string }[] = [];
  try {
    const until = Date.now() + 60_000;
    while (!under(root).some((p) => fixture.test(p.args))) {
      assert.ok(Date.now() < until, `${file} started its fixture`);
      assert.equal(run.exitCode, null, `${file} still runs`);
      await sleep(50);
    }
    // The run is stopped from outside, as Ctrl-C or a CI step limit would: no finally runs in the test process.
    process.kill(-run.pid!, 'SIGKILL');
    const gone = Date.now() + 5_000;
    while ((left = under(root)).length && Date.now() < gone) await sleep(100);
    assert.deepEqual(left, [], `no fixture of ${file} outlives its killed test process`);
  } finally {
    try {
      process.kill(-run.pid!, 'SIGKILL');
    } catch {
      /* already gone */
    }
    for (const { pid } of under(root))
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('B-382: the timing reporter test leaves no hung fixture when its test process is killed', supported, () =>
  killedMidRun('test/test-timing-reporter.test.mjs', /hung\.test\.mjs/),
);

test(
  'B-382: the B-270 stop test leaves no service fixture (the detached eva) when its test process is killed',
  supported,
  () =>
    killedMidRun('test/lifecycle-stop-descendants.test.ts', / -e process\.on\('SIGTERM'.*nerv-service-[^/]+\/eva\b/),
);
