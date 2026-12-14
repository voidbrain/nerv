import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const norm = (value: string) => value.replaceAll('\\', '/').toLowerCase();

function hungProcesses(root: string): { pid: number; args: string }[] {
  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
      ],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    );
    assert.equal(ps.status, 0, ps.stderr);
    const needle = norm(root);
    return ps.stdout.split(/\r?\n/).flatMap((line) => {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m) return [];
      const pid = Number(m[1]);
      const args = m[2]!;
      const lower = norm(args);
      return pid !== process.pid && lower.includes(needle) && lower.includes('hung.test.mjs') ? [{ pid, args }] : [];
    });
  }
  const ps = spawnSync('ps', ['-axo', 'pid=,stat=,args='], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(ps.status, 0, ps.stderr);
  return ps.stdout.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m || m[2]!.startsWith('Z')) return [];
    const pid = Number(m[1]);
    const args = m[3]!;
    return pid !== process.pid && args.includes(root) && args.includes('hung.test.mjs') ? [{ pid, args }] : [];
  });
}

function stopLeftover(pids: number[]): void {
  for (const pid of pids) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
}

test(
  'B-363: test/test-timing-reporter.test.mjs stops its hung fixture process group and removes its temporary folder',
  { timeout: 60_000 },
  () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-timing-check-'));
    let leftover: { pid: number; args: string }[] = [];
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: root, TMP: root, TEMP: root };
      delete env.NODE_TEST_CONTEXT;
      const res = spawnSync(process.execPath, ['--test', 'test/test-timing-reporter.test.mjs'], {
        cwd: join(import.meta.dirname, '..'),
        env,
        encoding: 'utf8',
        timeout: 45_000,
      });
      leftover = hungProcesses(root);
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.deepEqual(
        leftover,
        [],
        'no hung.test.mjs fixture process remains after test/test-timing-reporter.test.mjs ends',
      );
      assert.deepEqual(readdirSync(root), [], 'every temporary fixture folder was removed');
    } finally {
      stopLeftover(leftover.map((p) => p.pid));
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
