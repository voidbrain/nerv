import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { isRemoteGitArgs, runRemoteGitAsync, runRemoteGitSync, type RemoteGitError } from '../src/remote-git.ts';
import { landedFile, readKnownPackages } from '../src/package-request.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';
import { fetchIntoQuarantine } from '../src/quarantine.ts';
import { runUpdateGit } from '../src/update-availability.ts';
import { command, CommandTimedOut } from '../src/node-lifecycle-execution.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const shQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Stand-in `git` script on PATH that starts a background child (`sleep <childSleep> && touch <marker>`: a stopped sleep leaves no mark) and hangs.
 * A timeout that kills only git leaves the child alive to write `marker`.
 */
function hangingGit(options: { childSleepSec?: number; parentSleepSec?: number; execSleepOnly?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-hanging-git-'));
  dirs.push(dir);
  const marker = join(dir, 'outlived-git');
  const started = join(dir, 'started');
  const pidFile = join(dir, 'git.pid');
  const childSleep = options.childSleepSec ?? 2;
  const parentSleep = options.parentSleepSec ?? 10;
  const script = options.execSleepOnly
    ? ['#!/bin/sh', `printf '%s' "$$" > ${shQuote(pidFile)}`, `: > ${shQuote(started)}`, `exec sleep ${parentSleep}`]
    : [
        '#!/bin/sh',
        `(sleep ${childSleep} && : > ${shQuote(marker)}) </dev/null >/dev/null 2>&1 &`,
        `: > ${shQuote(started)}`,
        `sleep ${parentSleep}`,
      ];
  writeFileSync(join(dir, 'git'), `${script.join('\n')}\n`);
  chmodSync(join(dir, 'git'), 0o755);
  const prevPath = process.env.PATH;
  process.env.PATH = `${dir}:${prevPath ?? ''}`;
  return {
    dir,
    marker,
    started,
    pidFile,
    restore: () => {
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    },
  };
}

/** Stand-in `git` script on PATH that prints stdout/stderr and exits with a fixed code. */
function scriptedGit(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-scripted-git-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'git'), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, 'git'), 0o755);
  const prevPath = process.env.PATH;
  process.env.PATH = `${dir}:${prevPath ?? ''}`;
  return {
    dir,
    restore: () => {
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    },
  };
}

async function waitForFile(path: string, timeoutMs = 5_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (existsSync(path)) return true;
    await sleep(25);
  }
  return existsSync(path);
}

async function waitForExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return true;
    }
    await sleep(25);
  }
  return false;
}

describe('B-474-T01 shared remote git tree runner', () => {
  it('identifies remote git subcommands past global git flags', () => {
    assert.equal(isRemoteGitArgs(['fetch', 'origin', 'main']), true);
    assert.equal(isRemoteGitArgs(['-C', '/tmp/repo', 'fetch', '-q', 'origin', 'main']), true);
    assert.equal(isRemoteGitArgs(['-c', 'core.fsmonitor=false', '-C', '/tmp/repo', 'ls-remote', 'origin']), true);
    assert.equal(isRemoteGitArgs(['--git-dir=/tmp/repo/.git', 'push', 'origin', 'main']), true);
    assert.equal(isRemoteGitArgs(['clone', '--depth', '1', 'https://example.invalid/r.git', '/tmp/out']), true);
    assert.equal(isRemoteGitArgs(['--no-pager', '-C', '/tmp/repo', 'pull']), true);

    assert.equal(isRemoteGitArgs(['-C', '/tmp/repo', 'rev-parse', 'HEAD']), false);
    assert.equal(isRemoteGitArgs(['-C', '/tmp/repo', 'show', 'origin/main:fetch']), false);
    assert.equal(isRemoteGitArgs(['-C', 'fetch', 'status']), false);
    assert.equal(isRemoteGitArgs(['--', 'fetch']), false);
    assert.equal(isRemoteGitArgs([]), false);
  });

  it(
    'passes stdout, stderr and exit status through on normal success and failure',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const ok = scriptedGit("printf 'hello\\n'; exit 0");
      try {
        assert.equal(runRemoteGitSync(['fetch', 'origin'], { timeoutMs: 5_000, encoding: 'utf8' }), 'hello\n');
        const asyncOk = await runRemoteGitAsync(['fetch', 'origin'], { timeoutMs: 5_000 });
        assert.equal(asyncOk.status, 0);
        assert.equal(asyncOk.out, 'hello\n');
        assert.equal(asyncOk.timedOut, false);
      } finally {
        ok.restore();
      }

      const fail = scriptedGit("printf 'bad remote\\n' >&2; exit 128");
      try {
        assert.throws(
          () => runRemoteGitSync(['fetch', 'origin'], { timeoutMs: 5_000, encoding: 'utf8' }),
          (err: unknown) => {
            const e = err as RemoteGitError;
            assert.equal(e.status, 128);
            assert.equal(e.timedOut, false);
            assert.match(e.message, /bad remote/);
            assert.doesNotMatch(e.message, /spawnSync/);
            return true;
          },
        );
        const asyncFail = await runRemoteGitAsync(['fetch', 'origin'], { timeoutMs: 5_000 });
        assert.equal(asyncFail.status, 128);
        assert.equal(asyncFail.timedOut, false);
        assert.match(asyncFail.err, /bad remote/);
      } finally {
        fail.restore();
      }
    },
  );

  it(
    'B-436-T15 a stopped call stops its git and what git started, long before its time limit',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const hanging = hangingGit();
      const stop = new AbortController();
      const timer = setInterval(() => existsSync(hanging.started) && stop.abort(), 20);
      try {
        const res = await runRemoteGitAsync(['fetch', 'origin', 'main'], { timeoutMs: 60_000, signal: stop.signal });
        assert.equal(res.timedOut, true);
        assert.equal(existsSync(hanging.started), true);
      } finally {
        clearInterval(timer);
        hanging.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(hanging.marker), false, 'no remote-side process is left');
    },
  );

  it(
    'stops the whole process tree on timeout in sync and async modes',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const syncGit = hangingGit();
      try {
        const started = Date.now();
        assert.throws(
          () => runRemoteGitSync(['fetch', 'origin', 'main'], { timeoutMs: 300, encoding: 'utf8' }),
          (err: unknown) => {
            const e = err as RemoteGitError;
            assert.equal(e.timedOut, true);
            assert.equal(e.code, 'ETIMEDOUT');
            return true;
          },
        );
        const elapsed = Date.now() - started;
        assert.ok(elapsed < 8_000, `sync timeout stopped promptly (${elapsed} ms)`);
      } finally {
        syncGit.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(syncGit.marker), false, 'sync timeout left no remote-side process');

      const asyncGit = hangingGit();
      try {
        const started = Date.now();
        const res = await runRemoteGitAsync(['fetch', 'origin', 'main'], { timeoutMs: 300 });
        const elapsed = Date.now() - started;
        assert.equal(res.timedOut, true);
        assert.ok(elapsed < 8_000, `async timeout stopped promptly (${elapsed} ms)`);
      } finally {
        asyncGit.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(asyncGit.marker), false, 'async timeout left no remote-side process');
    },
  );

  it(
    'handles missing and failing taskkill cleanly and falls back to killing git',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const missingDir = mkdtempSync(join(tmpdir(), 'nerv-taskkill-'));
      dirs.push(missingDir);
      const failingTaskkill = join(missingDir, 'taskkill-fail');
      writeFileSync(failingTaskkill, '#!/bin/sh\nexit 1\n');
      chmodSync(failingTaskkill, 0o755);

      for (const taskkill of [join(missingDir, 'no-such-taskkill'), failingTaskkill]) {
        const syncGit = hangingGit({ execSleepOnly: true });
        try {
          assert.throws(
            () =>
              runRemoteGitSync(['fetch', 'origin', 'main'], {
                timeoutMs: 1500,
                encoding: 'utf8',
                platform: 'win32',
                taskkill,
              }),
            (err: unknown) => (err as RemoteGitError).timedOut === true,
          );
        } finally {
          syncGit.restore();
        }
        assert.equal(existsSync(syncGit.pidFile), true, 'stand-in git started before timeout');
        const syncPid = Number(readFileSync(syncGit.pidFile, 'utf8').trim());
        assert.equal(await waitForExit(syncPid), true, `fallback killed git when taskkill failed (${taskkill})`);

        const asyncGit = hangingGit({ execSleepOnly: true });
        try {
          const res = await runRemoteGitAsync(['fetch', 'origin', 'main'], {
            timeoutMs: 1500,
            platform: 'win32',
            taskkill,
          });
          assert.equal(res.timedOut, true);
        } finally {
          asyncGit.restore();
        }
        assert.equal(existsSync(asyncGit.pidFile), true, 'stand-in git started before async timeout');
        const asyncPid = Number(readFileSync(asyncGit.pidFile, 'utf8').trim());
        assert.equal(await waitForExit(asyncPid), true, `async fallback killed git (${taskkill})`);
      }
    },
  );

  it(
    'stops children that git starts at the very moment of its limit',
    { skip: process.platform === 'win32', timeout: 30_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-forking-git-'));
      dirs.push(dir);
      // Starts one child after another, each of which marks that it lived for 4 s.
      const script = `#!/bin/sh
i=0
while [ $i -lt 25 ]; do (sleep 4 && : > "$2") </dev/null >/dev/null 2>&1 &
i=$((i+1)); done
sleep 10
`;
      writeFileSync(join(dir, 'git'), script);
      chmodSync(join(dir, 'git'), 0o755);
      const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}` };
      const marks = Array.from({ length: 24 }, (_, i) => join(dir, `mark-${i}`));
      for (let i = 0; i < marks.length; i += 4)
        await Promise.all(
          marks
            .slice(i, i + 4)
            .map((mark, j) => runRemoteGitAsync(['fetch', mark], { env, timeoutMs: 40 + (i + j) * 2 })),
        );
      await sleep(4_500);
      assert.deepEqual(marks.filter((m) => existsSync(m)).length, 0, 'children outlived their git');
    },
  );

  it(
    'with a grace git is asked to end first, and one that does not is ended all the same',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-remote-git-grace-'));
      dirs.push(dir);
      const [tidy, stubborn] = [join(dir, 'tidied'), join(dir, 'outlived')];
      const run = async (body: string) => {
        const git = scriptedGit(body);
        try {
          return await runRemoteGitAsync(['fetch', 'origin'], { timeoutMs: 700, graceMs: 700 });
        } finally {
          git.restore();
        }
      };
      const asked = await run(`trap ': > ${shQuote(tidy)}; exit 1' TERM\nwhile :; do sleep 0.1; done`);
      assert.equal(asked.timedOut, true);
      assert.equal(existsSync(tidy), true, 'git took its files away');
      const forced = await run(`trap '' TERM\nsleep 3\n: > ${shQuote(stubborn)}`);
      assert.equal(forced.timedOut, true);
      await sleep(3_000);
      assert.equal(existsSync(stubborn), false, 'one that does not listen is ended');
    },
  );

  it(
    'stops the detached process group when the parent process dies inside the timeout window',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      const moduleUrl = new URL('../src/remote-git.ts', import.meta.url).href;
      try {
        const code = `import { runRemoteGitAsync } from ${JSON.stringify(moduleUrl)}; await runRemoteGitAsync(['fetch', 'origin', 'main'], { timeoutMs: 10000 });`;
        const helper = spawn(process.execPath, ['--input-type=module', '-e', code], {
          env: { ...process.env, PATH: `${git.dir}:${process.env.PATH ?? ''}` },
          stdio: 'ignore',
        });
        assert.equal(await waitForFile(git.started), true, 'helper started stand-in git');
        const exited = new Promise<void>((resolve) => helper.once('close', () => resolve()));
        helper.kill('SIGKILL');
        await exited;
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'detached group did not outlive the killed parent');
    },
  );
});

describe('B-474-T01 remote git call families leave no transport process on timeout', () => {
  it(
    'package-request: landedFile ls-remote leaves no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      try {
        const started = Date.now();
        const file = await landedFile(git.dir, 'main', 'package-lock.json', 300);
        const elapsed = Date.now() - started;
        assert.equal(file, undefined);
        assert.ok(elapsed < 8_000, `landedFile timed out promptly (${elapsed} ms)`);
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'landedFile ls-remote left no remote-side process');
    },
  );

  it(
    'package-request: readKnownPackages fetch leaves no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      try {
        const started = Date.now();
        const known = await readKnownPackages([{ id: 'other', localPath: git.dir, defaultBranch: 'main' }], 'job', 300);
        const elapsed = Date.now() - started;
        assert.equal(known.size, 0);
        assert.ok(elapsed < 8_000, `readKnownPackages timed out promptly (${elapsed} ms)`);
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'readKnownPackages fetch left no remote-side process');
    },
  );

  it(
    'solution-order-job: proposeFromOrigin fetch leaves no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      try {
        const started = Date.now();
        const request = { checkout: git.dir, refs: [], deps: {}, base: 'a'.repeat(64), fetchTimeoutMs: 300 };
        assert.throws(() => proposeFromOrigin(request));
        const elapsed = Date.now() - started;
        assert.ok(elapsed < 8_000, `proposeFromOrigin timed out promptly (${elapsed} ms)`);
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'solution-order-job fetch left no remote-side process');
    },
  );

  it(
    'quarantine: fetchIntoQuarantine clone leaves no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      try {
        const started = Date.now();
        const target = 'https://example.invalid/sample.git';
        await assert.rejects(fetchIntoQuarantine(target, { kind: 'repo', baseDir: git.dir, timeoutMs: 300 }));
        const elapsed = Date.now() - started;
        assert.ok(elapsed < 8_000, `fetchIntoQuarantine timed out promptly (${elapsed} ms)`);
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'quarantine clone left no remote-side process');
    },
  );

  it(
    'update-availability and coordinator-liveness: runUpdateGit ls-remote and fetch leave no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const lsGit = hangingGit();
      try {
        const started = Date.now();
        const r = await runUpdateGit(['ls-remote', '--exit-code', 'origin', 'refs/heads/main'], lsGit.dir, {
          timeoutMs: 300,
        });
        const elapsed = Date.now() - started;
        assert.equal(r.status, 1);
        assert.equal(r.err, 'git ls-remote from origin did not finish within 0.3 s.');
        assert.ok(elapsed < 8_000, `runUpdateGit ls-remote timed out promptly (${elapsed} ms)`);
      } finally {
        lsGit.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(lsGit.marker), false, 'runUpdateGit ls-remote left no remote-side process');

      const fetchGit = hangingGit();
      try {
        const started = Date.now();
        const r = await runUpdateGit(['fetch', '-q', 'origin', 'main'], fetchGit.dir, { timeoutMs: 300 });
        const elapsed = Date.now() - started;
        assert.equal(r.status, 1);
        assert.equal(r.err, 'git fetch from origin did not finish within 0.3 s.');
        assert.ok(elapsed < 8_000, `runUpdateGit fetch (with retry) timed out promptly (${elapsed} ms)`);
      } finally {
        fetchGit.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(fetchGit.marker), false, 'runUpdateGit fetch left no remote-side process');
    },
  );

  it(
    'node-lifecycle and nerv-update: lifecycle git fetch leaves no process after timeout',
    { skip: process.platform === 'win32', timeout: 15_000 },
    async () => {
      const git = hangingGit();
      try {
        const started = Date.now();
        await assert.rejects(
          command('git', ['-C', git.dir, 'fetch', '--no-tags', 'origin', 'main'], undefined, 300, {
            GIT_TERMINAL_PROMPT: '0',
            PATH: `${git.dir}:${process.env.PATH ?? ''}`,
          }),
          (err: unknown) => {
            assert.ok(err instanceof CommandTimedOut);
            assert.equal(err.message, 'Lifecycle command timed out; effects remain uncertain.');
            return true;
          },
        );
        const elapsed = Date.now() - started;
        assert.ok(elapsed < 8_000, `lifecycle git fetch timed out promptly (${elapsed} ms)`);
      } finally {
        git.restore();
      }
      await sleep(2_400);
      assert.equal(existsSync(git.marker), false, 'lifecycle git fetch left no remote-side process');
    },
  );
});
