// B-586: a child process that ends, or closes its input, before NERV has written all of it costs that one piece of
// work, never NERV: the write fails (EPIPE), and an error nobody listens for ends the whole process. Invented data only.
import assert from 'node:assert/strict';
import child, { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { runCodingJobInWorktree } from '../src/coding-job.ts';
import { runEva03Job } from '../src/eva-runner.ts';
import { McpClient } from '../src/mcp.ts';

const dirs: string[] = [];
const savedPath = process.env.PATH ?? '';
afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  process.env.PATH = savedPath;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `nerv-b586-${name}-`));
  dirs.push(dir);
  return dir;
};

describe(
  "B-586: Git ends before NERV has written a job's objects to it",
  { skip: process.platform === 'win32' },
  () => {
    /** A job that leaves more object names than a pipe holds, with a `git` whose given command does `script`. */
    async function job(scripts: Record<string, string>, packed = false) {
      const root = folder('git');
      const repo = join(root, 'sample');
      execFileSync('git', ['init', '-q', '-b', 'main', repo]);
      const who = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
      execFileSync('git', ['-C', repo, ...who, 'commit', '-q', '--allow-empty', '-m', 'a']);
      const real = savedPath
        .split(delimiter)
        .map((dir) => join(dir, 'git'))
        .find((path) => existsSync(path));
      const cases = Object.entries(scripts).map(([command, script]) => `${command}) ${script};;`);
      const bin = join(root, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in\n${cases.join('\n')}\nesac\nexec '${real}' "$@"\n`);
      chmodSync(join(bin, 'git'), 0o755);
      return runCodingJobInWorktree(
        { repoId: 'sample', jobId: 'b586', prompt: 'x' },
        [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
        async () => {
          const own = join(repo, '.git', 'nerv-runs', 'job-b586', 'objects');
          const objects = join(own, 'ab');
          mkdirSync(objects);
          if (packed) {
            mkdirSync(join(own, 'pack'));
            writeFileSync(join(own, 'pack', `pack-${'a'.repeat(40)}.pack`), 'PACK');
          } else for (let i = 0; i < 4000; i++) writeFileSync(join(objects, i.toString(16).padStart(38, '0')), '');
          process.env.PATH = `${bin}${delimiter}${savedPath}`;
          return { testPassed: true, testSummary: 'ok', tokens: 0, costUsd: 0 };
        },
        { startRef: 'main' },
      );
    }

    // B-586-T02: as when Git is gone, or the Mac has no process left to give.
    for (const [command, packed] of [
      ['pack-objects', false],
      ['index-pack', false],
      ['index-pack', true],
    ] as const)
      it(`${command} cannot start${packed ? ', for a pack' : ''}`, async () => {
        const spawn = child.spawn as (...args: unknown[]) => unknown;
        let stopped = 0;
        // With no time limit: Node 24 keeps the timer of a child that never started, and this file would wait for it.
        mock.method(child, 'spawn', (file: string, args: string[], options: object) =>
          file === 'git' && args[0] === command && ++stopped
            ? spawn('/nowhere/git', args, { ...options, timeout: undefined })
            : spawn(file, args, options),
        );
        syncBuiltinESMExports();
        const done = await job({}, packed);
        assert.equal(stopped, 1);
        assert.equal(done.status, 'failed', JSON.stringify(done));
        assert.match(done.testResult.summary, /could not take the job's objects/);
      });

    it('B-586-T03: index-pack cannot be asked for at all: pack-objects, which would wait for ever, is ended', async () => {
      const spawn = child.spawn as (...args: unknown[]) => child.ChildProcess;
      let pack: child.ChildProcess | undefined;
      mock.method(child, 'spawn', (file: string, args: string[], options: object) => {
        // As when the system has no memory for it: Node throws at once instead of giving back a child.
        if (file === 'git' && args[0] === 'index-pack')
          throw Object.assign(new Error('spawn ENOMEM'), { code: 'ENOMEM' });
        const one = spawn(file, args, options);
        if (file === 'git' && args[0] === 'pack-objects') pack = one;
        return one;
      });
      syncBuiltinESMExports();
      try {
        const done = await job({});
        assert.equal(done.status, 'failed', JSON.stringify(done));
        assert.match(done.testResult.summary, /could not take the job's objects/);
        for (let i = 0; i < 100 && pack!.signalCode === null; i++) await new Promise((r) => setTimeout(r, 20));
        assert.equal(pack!.signalCode, 'SIGTERM');
      } finally {
        pack?.kill('SIGKILL');
      }
    });

    it('pack-objects ends without reading the names', async () => {
      const done = await job({ 'pack-objects': 'exit 1' });
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.testResult.summary, /could not take the job's objects/);
    });

    it('index-pack ends while pack-objects still writes, which does not wait for it', async () => {
      const done = await job({
        'pack-objects': 'cat > /dev/null; head -c 4000000 /dev/zero; exit 0',
        'index-pack': 'exit 1',
      });
      assert.equal(done.status, 'failed', JSON.stringify(done));
      assert.match(done.testResult.summary, /could not take the job's objects/);
    });
  },
);

it('B-586: an MCP server that closes its input fails the call, not NERV', async () => {
  // Through the file number: closing process.stdin would leave the pipe itself open.
  const script = `const fs = require('node:fs');
fs.readSync(0, Buffer.alloc(65536));
fs.closeSync(0);
console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
setTimeout(() => process.exit(3), 1000);`;
  const client = new McpClient({ id: 'sample', command: process.execPath, args: ['-e', script] });
  try {
    await assert.rejects(client.listTools(), /MCP server ended \(exit 3\)/);
  } finally {
    client.close();
  }
});

// Windows gives NERV no write error for this one, so its call ends at the 20 s limit there (CI run 51458294761).
it(
  'B-586-T02: an MCP server that closes its input and lives on fails the call within seconds',
  { skip: process.platform === 'win32' },
  async () => {
    // Through the file number: closing process.stdin would leave the pipe itself open.
    const script = `const fs = require('node:fs');
fs.readSync(0, Buffer.alloc(65536));
fs.closeSync(0);
console.log(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
setTimeout(() => {}, 60000);`;
    const client = new McpClient({ id: 'sample', command: process.execPath, args: ['-e', script] });
    const from = Date.now();
    try {
      await assert.rejects(client.listTools(), /MCP server closed its input/);
      // Not after the 20 s a server has to answer (B-586-T02).
      assert.ok(Date.now() - from < 10_000);
    } finally {
      client.close();
    }
  },
);

it(
  'B-586: a script plan that closes its input before the answer ends by itself, not NERV',
  { skip: process.platform !== 'darwin' && process.platform !== 'linux' },
  async () => {
    const done = await runEva03Job({
      jobId: 'b586',
      command: process.execPath,
      args: ['-e', "require('node:fs').closeSync(0); console.log('ask'); setTimeout(() => {}, 500)"],
      ...(process.platform === 'linux'
        ? { bwrapPath: join(import.meta.dirname, 'fixtures', 'eva', 'unconfined-bwrap') }
        : {}),
      onBridgeLine: (_line, send) => send('answer'),
    });
    assert.equal(done.exitCode, 0, done.stderr);
  },
);
