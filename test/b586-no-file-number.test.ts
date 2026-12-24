// B-586-T03: with no file number left (EMFILE) Node gives back a child with no streams at all, and its error comes a
// moment later. Code that used the streams before it listened for that error threw, and the error then ended NERV.
import assert from 'node:assert/strict';
import child, { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createAgentRunner } from '../src/coding-agents.ts';
import { openMacInputSession } from '../src/desktop-macos-driver.ts';
import { Lander } from '../src/lander.ts';
import { McpClient } from '../src/mcp.ts';
import { runNodeCommand } from '../src/node-inspection.ts';
import { command } from '../src/node-lifecycle-execution.ts';
import { ProcessClient } from '../src/process-client.ts';
import { startTerminalHost } from '../src/terminal-host.ts';
import { runUpdateGit } from '../src/update-availability.ts';
import { updateCommand } from '../src/update-cli.ts';

const failure = () => Object.assign(new Error('spawn x EMFILE'), { code: 'EMFILE', syscall: 'spawn x' });
/** Every child given out in a test; none of them started. */
const given: ChildProcess[] = [];
beforeEach(() => {
  const give = () => {
    // As Node does it: no streams, no pid, and the error on the next tick (seen with Node 24 and 26 on macOS).
    const one = new (ChildProcess as unknown as new () => ChildProcess)();
    process.nextTick(() => Object.assign(one, { exitCode: -24 }).emit('error', failure()));
    given.push(one);
    return one;
  };
  mock.method(child, 'spawn', give);
  mock.method(child, 'fork', give);
  syncBuiltinESMExports();
});
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  given.length = 0;
});
/** An error of its own can follow later, such as a signal that could not be sent. */
const again = async () => {
  await new Promise((r) => setImmediate(r));
  assert.equal(given.length > 0, true);
  for (const one of given) assert.doesNotThrow(() => one.emit('error', new Error('kill EPERM')));
};

describe('B-586-T03: with no file number left, a child that cannot start costs one piece of work', () => {
  it('an MCP server', async () => {
    const client = new McpClient({ id: 'sample', command: process.execPath, args: [] });
    await assert.rejects(client.listTools(), /MCP server could not start: spawn x EMFILE/);
    client.close();
    await again();
  });

  it('a coding agent', { skip: process.platform === 'win32' }, async () => {
    const run = createAgentRunner('claude', { bin: 'claude', timeoutMs: 5000 });
    await assert.rejects(
      run(tmpdir(), 'x', new AbortController().signal),
      /setup: claude could not start: spawn x EMFILE/,
    );
    await again();
  });

  it('a coding agent of a job that is already cancelled', { skip: process.platform === 'win32' }, async () => {
    const run = createAgentRunner('claude', { bin: 'claude', timeoutMs: 5000 });
    await assert.rejects(run(tmpdir(), 'x', AbortSignal.abort()), /could not start/);
    await again();
  });

  it('git for the update check', async () => {
    assert.deepEqual(await runUpdateGit(['status'], tmpdir()), { status: 1, out: '', err: 'spawn x EMFILE' });
    await again();
  });

  it('a command of an install or an update', async () => {
    await assert.rejects(command('x', []), /Lifecycle command could not start/);
    await assert.rejects(
      command('x', [], undefined, 5000, {}, (line) => line),
      /Lifecycle command could not start/,
    );
    await again();
  });

  it('the inspection of another machine', async () => {
    const request = { program: 'x', args: [], input: 'y', timeoutMs: 5000, maxBytes: 100 };
    await assert.rejects(runNodeCommand(request), /Inspection client could not start/);
    await again();
  });

  it('the desktop input helper', async () => {
    const session = openMacInputSession();
    await assert.rejects(session.releaseButtons(), /The desktop input helper stopped: spawn x EMFILE/);
    session.close();
    await again();
  });

  it('`nerv update --background` says so in its own words', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-b586-t03-'));
    try {
      await assert.rejects(updateCommand(['--background'], home), /The background update did not start/);
      await again();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("one of NERV's own processes", async () => {
    const client = new ProcessClient(new URL('file:///nowhere.ts'), [], 'tools', 1000, 1000);
    assert.equal(await (client as unknown as { ready: Promise<boolean> }).ready, false);
    await again();
    await client.close();
  });

  it('the terminal host', async () => {
    const heard: string[] = [];
    const host = startTerminalHost((e) => heard.push(e.type));
    await again();
    assert.deepEqual(heard, ['gone']);
    await host.stop();
  });

  it('the lander', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-b586-t03-'));
    try {
      writeFileSync(join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh'), '');
      const notices: string[] = [];
      const db = new DatabaseSync(':memory:');
      const lander = new Lander({ db, checkout: () => dir, notify: (m) => notices.push(m), toolDirs: [dir] });
      lander.request({ repo: 'alpha', pr: 1, head: 'a'.repeat(40) } as never, 'one');
      await again();
      await lander.settled('alpha');
      assert.match(notices.join(), /Lander for alpha could not start in .*: spawn x EMFILE/);
      assert.equal(given.length, 1);
      lander.stop();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
