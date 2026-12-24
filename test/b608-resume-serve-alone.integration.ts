// B-608-T04: the service is stopped while it resumes a coding session. macOS kills a service 5 seconds after its signal
// (launchd's default: NERV's definition names no other time), so this test does the same to a service of its own, with
// an invented home and a stand-in named claude alone on PATH.
// "-alone": npm run test:headless runs it after the other files. It takes about 37 s on Linux, and beside it
// headless.integration.ts, at 17 to 29 s of its 30 s already, ran out of time (PR #2630).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readScrolls } from '../src/config.ts';
import { Store } from '../src/store.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const LAUNCHD_MS = 5000;
const dirs: string[] = [];
const pids: number[] = [];
let service: ChildProcess | undefined;
let request: Socket | undefined;
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (what: string, ok: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !ok();) {
    assert.ok(Date.now() < end, `in time: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const killGroup = () => {
  try {
    process.kill(-service!.pid!, 'SIGKILL');
  } catch {
    // ended, as it should
  }
};
const freePort = () =>
  new Promise<number>((done) => {
    const taken = createServer().listen(0, '127.0.0.1', () => {
      const { port } = taken.address() as { port: number };
      taken.close(() => done(port));
    });
  });

/** A service that resumes a session whose program and its child, in a group of its own, ignore the signal. */
async function resuming() {
  const [home, bin, repoPath] = [tempDir('nerv-b608-home-'), tempDir('nerv-b608-bin-'), tempDir('nerv-b608-repo-')];
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, NERV_HOME: home, NERV_OLLAMA: 'http://127.0.0.1:9' };
  for (const k of ['NERV_TOKEN', 'NERV_PORT', 'NODO_HOME', 'NODO_TOKEN', 'NODO_PORT']) delete env[k];
  env.PATH = `${bin}:/usr/bin:/bin`;
  const git = (...args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'init');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' "$(dirname "$0")/agent.mjs"\n`, {
    mode: 0o755,
  });
  writeFileSync(
    join(bin, 'agent.mjs'),
    `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
const own = spawn('/bin/sh', ['-c', "trap '' TERM; while :; do sleep 0.2; done"], { detached: true, stdio: 'ignore' });
writeFileSync('child.pid', String(own.pid));
writeFileSync('main.pid', String(process.pid));
setInterval(() => {}, 1000);
`,
  );
  execFileSync(process.execPath, [CLI, 'init'], { env, stdio: 'pipe' });
  const port = await freePort();
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port, language: 'en', timeZone: 'Europe/Rome' }));
  const open = () => new Store(join(home, 'nerv.sqlite'), readScrolls(home), { home });
  const store = open();
  store.sessionLimits.record({ sessionId: 'sess-0010', repoPath, branch: 'main', resetAt: Date.now() - 1000 });
  store.close();
  // The leader of a group, as launchd starts it: at its end launchd kills what is left of the group.
  service = spawn(process.execPath, [CLI, 'serve'], { env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  service.stdout!.setEncoding('utf8').on('data', (d: string) => (said += d));
  const agents = () =>
    ['main.pid', 'child.pid'].map((name) => {
      const file = join(repoPath, name);
      return existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0;
    });
  await until('the service listens and resumes', () => said.includes(`:${port}`) && agents().every(Boolean));
  pids.push(...agents());
  // Two rounds of its list of processes.
  await new Promise((r) => setTimeout(r, 2500));
  return { port, open, said: () => said };
}
const ended = () => service!.exitCode !== null || service!.signalCode !== null;

afterEach(() => {
  request?.destroy();
  if (service) killGroup();
  service = undefined;
  for (const pid of pids.splice(0))
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ended, as it should
    }
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true, maxRetries: 5 });
});

describe('B-608-T04 the service is stopped while it resumes a session', { skip: process.platform === 'win32' }, () => {
  it('killed 5 s after its signal, with a request still open, it has ended the session and told the owner', async () => {
    const { port, open } = await resuming();
    request = connect(port, '127.0.0.1');
    await new Promise((done) => request!.once('connect', done));
    request.on('error', () => {}).write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n');
    await new Promise((r) => setTimeout(r, 200));
    service!.kill('SIGTERM');
    const killed = setTimeout(killGroup, LAUNCHD_MS);
    await until('the service ends', ended);
    clearTimeout(killed);
    killGroup();
    assert.deepEqual(pids.map(alive), [false, false]);
    const store = open();
    try {
      const { status, leaseExpiresAt } = store.resumeIntents.list()[0]!;
      assert.deepEqual([status, leaseExpiresAt], ['failed', null]);
      const told = (store.inbox() as { message: string }[]).filter((m) => /sess-0010 .*uncommitted/.test(m.message));
      assert.equal(told.length, 1);
    } finally {
      store.close();
    }
  });

  it('one Ctrl-C that arrives twice, as `npm start` passes it on, is one', async () => {
    await resuming();
    service!.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 50));
    service!.kill('SIGINT');
    await until('the service ends', ended);
    assert.equal(service!.exitCode, 0);
    assert.deepEqual(pids.map(alive), [false, false]);
  });

  it('a second Ctrl-C ends it and the session at once, and the first one says that it is stopping', async () => {
    const { said } = await resuming();
    service!.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 300));
    const atOnce = said();
    await new Promise((r) => setTimeout(r, 900));
    service!.kill('SIGINT');
    await until('the service ends', ended, 3000);
    await until('the session ends', () => !pids.some(alive), 1000);
    assert.match(atOnce, /stopping/i);
  });
});
