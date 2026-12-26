// B-586-T04: the tools process tries again after a failed start with growing pauses up to a limit, nerv engines start
// ends with a plain message when its program cannot start, and stopping the terminal host in the same tick settles.
import assert from 'node:assert/strict';
import child, { ChildProcess, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { databasePath, initialize, saveTools } from '../src/config.ts';
import { executeEngineLifecycle, planEngineLifecycle, type ManagedEngineSpec } from '../src/engine-lifecycle.ts';
import { ProcessClient, STARTUP_MS } from '../src/process-client.ts';
import { Runtime } from '../src/runtime.ts';
import { startTerminalHost } from '../src/terminal-host.ts';

const dirs: string[] = [];
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const folder = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `nerv-b586-t04-${name}-`));
  dirs.push(dir);
  return dir;
};

const emfile = () => Object.assign(new Error('spawn x EMFILE'), { code: 'EMFILE', syscall: 'spawn x' });

/** A child as Node returns it with EMFILE: no streams, no pid, and its error on the next tick. */
function failedChild(): ChildProcess {
  const one = new (ChildProcess as unknown as new () => ChildProcess)();
  process.nextTick(() => Object.assign(one, { exitCode: -24 }).emit('error', emfile()));
  return one;
}

const until = async (ok: () => boolean | Promise<boolean>, what: string, timeoutMs = 5000) => {
  const end = Date.now() + timeoutMs;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
};

/** Stand-in tools child: says READY and answers tools.list. */
function writeToolsStub(dir: string): URL {
  const file = join(dir, 'tools-stub.mjs');
  writeFileSync(
    file,
    `process.on('message', (m) => {
  if (m && m.jsonrpc === '2.0') {
    const result = m.method === 'tools.list' ? [{ server: 'sample', tools: [] }] : { role: 'tools' };
    process.send({ jsonrpc: '2.0', id: m.id, result });
  }
});
process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.send({ nerv: 'ready' });
`,
  );
  return pathToFileURL(file);
}

function writeBrainStub(dir: string): URL {
  const file = join(dir, 'brain-stub.mjs');
  writeFileSync(
    file,
    `process.on('message', (m) => {
  if (m && m.jsonrpc === '2.0') process.send({ jsonrpc: '2.0', id: m.id, result: { role: 'brain' } });
});
process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.send({ nerv: 'ready' });
`,
  );
  return pathToFileURL(file);
}

describe('B-586-T04: tools process retries after a failed start', () => {
  it('tries again with growing pauses after EMFILE, logs each retry, and works once started', async () => {
    const dir = folder('retry');
    const entry = writeToolsStub(dir);
    const realFork = child.fork as (...args: unknown[]) => ChildProcess;
    const starts: number[] = [];
    const logs: string[] = [];
    mock.method(child, 'fork', (...args: unknown[]) => {
      starts.push(Date.now());
      if (starts.length <= 2) return failedChild();
      return realFork(...args);
    });
    syncBuiltinESMExports();

    const client = new ProcessClient(entry, [], 'tools', 1000, STARTUP_MS, {
      retryPausesMs: [40, 140, 300],
      log: (line) => logs.push(line),
    });
    try {
      await assert.rejects(client.call('tools.list'), /tools process unavailable/);
      await until(() => starts.length === 3, 'third start attempt');
      const listed = await client.call('tools.list');
      assert.deepEqual(listed, [{ server: 'sample', tools: [] }]);
      assert.equal(starts.length, 3);
      assert.ok(starts[1]! - starts[0]! >= 30, 'first pause waited');
      assert.ok(starts[2]! - starts[1]! >= 120, 'second pause grew');
      assert.equal(logs.length, 2);
      assert.match(logs[0]!, /trying again in 40 ms/);
      assert.match(logs[1]!, /trying again in 140 ms/);
    } finally {
      await client.close();
    }
  });

  it('stops trying at the limit and says it has given up', async () => {
    const dir = folder('limit');
    const entry = writeToolsStub(dir);
    const starts: number[] = [];
    const logs: string[] = [];
    mock.method(child, 'fork', () => {
      starts.push(Date.now());
      return failedChild();
    });
    syncBuiltinESMExports();

    const client = new ProcessClient(entry, [], 'tools', 1000, STARTUP_MS, {
      retryPausesMs: [20, 50],
      log: (line) => logs.push(line),
    });
    try {
      await until(() => logs.some((line) => /giving up/.test(line)), 'gave up');
      await new Promise((done) => setTimeout(done, 100));
      assert.equal(starts.length, 3);
      assert.equal(logs.length, 3);
      assert.match(logs[0]!, /trying again in 20 ms/);
      assert.match(logs[1]!, /trying again in 50 ms/);
      assert.match(logs[2]!, /giving up/);
    } finally {
      await client.close();
    }
  });

  it('does not send a call a second time after a failed start', async () => {
    const dir = folder('no-resend-start');
    const countFile = join(dir, 'count');
    const gotFile = join(dir, 'got');
    const readyFile = join(dir, 'ready');
    const file = join(dir, 'flaky-start.mjs');
    writeFileSync(
      file,
      `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const n = existsSync(${JSON.stringify(countFile)}) ? Number(readFileSync(${JSON.stringify(countFile)}, 'utf8')) + 1 : 1;
writeFileSync(${JSON.stringify(countFile)}, String(n));
if (n === 1) {
  setTimeout(() => process.exit(1), 20);
} else {
  process.on('message', (m) => {
    appendFileSync(${JSON.stringify(gotFile)}, JSON.stringify(m) + '\\n');
    if (m && m.jsonrpc === '2.0') process.send({ jsonrpc: '2.0', id: m.id, result: { role: 'tools' } });
  });
  process.on('disconnect', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
  process.send({ nerv: 'ready' });
  writeFileSync(${JSON.stringify(readyFile)}, 'ok');
}
`,
    );
    const logs: string[] = [];
    const client = new ProcessClient(pathToFileURL(file), [], 'tools', 1000, STARTUP_MS, {
      retryPausesMs: [25, 60],
      log: (line) => logs.push(line),
    });
    try {
      await assert.rejects(client.call('tools.list'), /tools process not ready; nothing was sent/);
      await until(() => existsSync(readyFile), 'second attempt ready');
      assert.equal(existsSync(gotFile), false, 'failed call was not sent to the restarted process');
      assert.deepEqual(await client.call('runtime.ping'), { role: 'tools' });
      const lines = readFileSync(gotFile, 'utf8').trim().split('\n');
      assert.equal(lines.length, 1);
      assert.equal(logs.length, 1);
      assert.match(logs[0]!, /trying again/);
    } finally {
      await client.close();
    }
  });

  it('behaves as today when it starts well, and never resends an in-flight call', async () => {
    const dir = folder('healthy-and-inflight');
    const gotFile = join(dir, 'got');
    const file = join(dir, 'dies-on-call.mjs');
    writeFileSync(
      file,
      `import { appendFileSync } from 'node:fs';
process.on('message', (m) => {
  appendFileSync(${JSON.stringify(gotFile)}, JSON.stringify(m) + '\\n');
  if (m && m.method === 'runtime.ping') {
    process.send({ jsonrpc: '2.0', id: m.id, result: { role: 'tools' } });
    return;
  }
  process.exit(1);
});
process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
process.send({ nerv: 'ready' });
`,
    );
    const logs: string[] = [];
    const client = new ProcessClient(pathToFileURL(file), [], 'tools', 1000, STARTUP_MS, {
      retryPausesMs: [20, 40],
      log: (line) => logs.push(line),
    });
    try {
      assert.deepEqual(await client.call('runtime.ping'), { role: 'tools' });
      assert.equal(logs.length, 0);
      await assert.rejects(
        client.call('tools.call', { server: 'sample', tool: 'act', args: {}, fingerprint: '0123456789abcdef' }),
        /tools process unavailable/,
      );
      await new Promise((done) => setTimeout(done, 80));
      const lines = readFileSync(gotFile, 'utf8').trim().split('\n');
      assert.equal(lines.length, 2, 'ping once and tools.call once, never resent');
      assert.equal(logs.length, 0, 'a process that started well does not start-retry');
    } finally {
      await client.close();
    }
  });

  it('Runtime recovers its tools process after EMFILE, and close stops waiting retries cleanly', async () => {
    const dir = folder('runtime');
    const home = join(dir, 'home');
    initialize(home);
    saveTools(home, { mcp: [{ id: 'sample', command: process.execPath, args: [] }], grants: [] });
    const toolsEntry = writeToolsStub(dir);
    const brainEntry = writeBrainStub(dir);
    const realFork = child.fork as (...args: unknown[]) => ChildProcess;

    let failCount = 1;
    let toolsStarts = 0;
    mock.method(child, 'fork', (modulePath: string | URL, ...rest: unknown[]) => {
      if (String(modulePath) === String(toolsEntry)) {
        toolsStarts++;
        if (toolsStarts <= failCount) return failedChild();
      }
      return realFork(modulePath, ...rest);
    });
    syncBuiltinESMExports();

    const logs: string[] = [];
    const runtime = new Runtime(databasePath(home), brainEntry, home, {
      toolsEntry,
      toolsRetryPausesMs: [30, 80],
      toolsLog: (line) => logs.push(line),
    });
    try {
      await runtime.ready();
      const first = (await runtime.modules()).find((m) => m.id === 'sample');
      assert.equal(first?.reachable, null, 'unavailable while the first start failed');
      await until(() => toolsStarts === 2, 'runtime retried tools process');
      await until(
        async () => (await runtime.modules()).find((m) => m.id === 'sample')?.reachable === true,
        'recovered',
      );
      assert.equal(logs.length, 1);
      assert.match(logs[0]!, /trying again in 30 ms/);
    } finally {
      await runtime.close();
    }

    // Closing NERV while it waits to try again leaves no timer behind and starts nothing.
    failCount = 10;
    toolsStarts = 0;
    const closingLogs: string[] = [];
    const closingRuntime = new Runtime(databasePath(home), brainEntry, home, {
      toolsEntry,
      toolsRetryPausesMs: [40, 60_000],
      toolsLog: (line) => closingLogs.push(line),
    });
    try {
      await closingRuntime.ready();
      await closingRuntime.modules();
      await until(() => closingLogs.length === 1, 'retry scheduled');
      await closingRuntime.close();
      await new Promise((done) => setTimeout(done, 100));
      assert.equal(toolsStarts, 1, 'no retry started after close');
    } finally {
      await closingRuntime.close();
    }

    // A long retry pause cleared on close leaves no timer holding the process open.
    const longLogs: string[] = [];
    const longClient = new ProcessClient(toolsEntry, [], 'tools', 1000, STARTUP_MS, {
      retryPausesMs: [60_000],
      log: (line) => longLogs.push(line),
    });
    try {
      await until(() => longLogs.length === 1, 'long retry scheduled');
      const beforeClose = Date.now();
      await longClient.close();
      assert.ok(Date.now() - beforeClose < 500, 'close settled without waiting for the retry timer');
    } finally {
      await longClient.close();
    }
  });
});

describe('B-586-T04: nerv engines start handles a program that cannot start', () => {
  const platform = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const emptyState = { receipt: null, endpointReachable: false, pidAlive: false, serviceInstalled: false };

  const missingSpec = (dir: string): ManagedEngineSpec => ({
    id: 'owned-missing',
    provider: 'ollama',
    locality: 'local',
    ownership: 'owned',
    mode: 'on-demand',
    selected: true,
    baseUrl: 'http://127.0.0.1:11435/v1',
    executable: join(dir, 'no-such-engine'),
    workingDirectory: dir,
  });

  it('rejects with a plain message when the engine program is missing and leaves no receipt', async () => {
    const dir = folder('engine-missing');
    const spec = missingSpec(dir);
    const plan = planEngineLifecycle(spec, 'start', platform, dir, emptyState);
    assert.equal(plan.ok, true);
    await assert.rejects(executeEngineLifecycle(plan, spec), /Owned local engine could not start .*program not found/);
    assert.equal(existsSync(plan.receiptPath), false);
    await new Promise((done) => setImmediate(done));
  });

  it('listens for EMFILE and any later child error', async () => {
    const dir = folder('engine-emfile');
    let one: ChildProcess | undefined;
    mock.method(child, 'spawn', () => (one = failedChild()));
    syncBuiltinESMExports();
    const spec = missingSpec(dir);
    const plan = planEngineLifecycle(spec, 'start', platform, dir, emptyState);
    await assert.rejects(executeEngineLifecycle(plan, spec), /Owned local engine could not start .*spawn x EMFILE/);
    assert.ok(one);
    assert.doesNotThrow(() => one!.emit('error', new Error('kill EPERM')));
  });

  it('nerv engines start ends with the plain message, not an uncaught error', async () => {
    const dir = folder('engine-cli');
    const home = join(dir, 'home');
    initialize(home);
    const spec = missingSpec(dir);
    const specFile = join(dir, 'engine.json');
    writeFileSync(specFile, JSON.stringify(spec));
    const res = await new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', 'engines', 'start', '--spec', specFile],
        { env: { ...process.env, NERV_HOME: home }, encoding: 'utf8' },
        (error, stdout, stderr) => done({ status: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
      ),
    );
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Owned local engine could not start .*program not found/);
    assert.doesNotMatch(res.stderr, /Unhandled 'error' event|at ChildProcess/);
  });
});

describe('B-586-T04: stopping the terminal host in the same tick as its failed start', () => {
  it('settles promptly and still handles later errors', async () => {
    let one: ChildProcess | undefined;
    mock.method(child, 'fork', () => (one = failedChild()));
    syncBuiltinESMExports();
    const heard: string[] = [];
    const host = startTerminalHost((e) => heard.push(e.type));
    await host.stop();
    assert.deepEqual(heard, ['gone']);
    assert.ok(one);
    assert.doesNotThrow(() => one!.emit('error', new Error('kill EPERM')));
    await host.stop();
  });
});
