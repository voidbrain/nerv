// B-493-T10: what an agy job left running is ended before NERV reads its lent Git folder. Found by its sandbox, which it
// cannot leave: here sandbox-exec stands in for agy's. Invented folders only.
import assert from 'node:assert/strict';
import childProcess, { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, describe, it, mock } from 'node:test';
import { endJobProcesses, folderId } from '../src/agy-leftovers.ts';
import { folderOutsideTemp } from './fixtures/outside-temp.ts';

const skip = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec';
const dirs: string[] = [];
const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folders() {
  const root = folderOutsideTemp('b493t10');
  dirs.push(root);
  const gitDir = join(root, 'job-b493.git');
  const other = join(root, 'job-other.git');
  mkdirSync(gitDir);
  mkdirSync(other);
  return { root, gitDir, other };
}

/**
 * A process in a session of its own, with no variable, folder or open file that ties it to the job. It ends when it is
 * killed or this test's process is gone (its input closes), never by the clock.
 */
async function running(writes: string | null) {
  const node = [process.execPath, '-e', "process.stdout.write('up'); process.stdin.resume()"];
  const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${writes}"))`;
  const [file, ...args] = writes ? ['/usr/bin/sandbox-exec', '-p', profile, ...node] : node;
  const child = spawn(file!, args, { detached: true, cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => undefined);
  started.push(child);
  await once(child.stdout, 'data');
  return child;
}

describe('B-493-T10: endJobProcesses', { skip }, () => {
  it('ends each process that may write the lent folder, and no other', async () => {
    const { gitDir, other } = folders();
    const [first, second, elsewhere, free] = await Promise.all([gitDir, gitDir, other, null].map(running));
    const gone = Promise.all([once(first!, 'exit'), once(second!, 'exit')]);
    const ended = await endJobProcesses(gitDir, folderId(gitDir));
    assert.deepEqual(
      ended.toSorted((a, b) => a - b),
      [first!.pid!, second!.pid!].toSorted((a, b) => a - b),
    );
    await gone;
    assert.equal(elsewhere!.exitCode ?? elsewhere!.signalCode, null, "another job's process runs on");
    assert.equal(free!.exitCode ?? free!.signalCode, null, 'a process with no sandbox runs on');
  });

  // A program that ends while NERV asks about it: 400 of them one after the other, about 2 s, then the shell ends.
  it('never takes a program that just ends for one of the job', async () => {
    const { gitDir } = folders();
    const script = 'i=0; while [ $i -lt 400 ]; do /usr/bin/true; i=$((i+1)); done';
    started.push(spawn('/bin/sh', ['-c', script], { stdio: 'ignore' }));
    assert.deepEqual(await endJobProcesses(gitDir, folderId(gitDir)), []);
  });

  // One short try: the stand-in ends by itself after 2,000 moves (about 20 s), and its group is ended after the test.
  it('ends a process that keeps moving on to a child of its own', async () => {
    const { gitDir } = folders();
    const beat = join(gitDir, 'beat');
    const script = `for (1 .. 2000) { exit if fork; open(F, '>>', '${beat}') or exit; print F 'x'; close F; select(undef, undef, undef, 0.01) }`;
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${gitDir}"))`;
    const args = ['-p', profile, '/usr/bin/perl', '-e', script];
    const chain = spawn('/usr/bin/sandbox-exec', args, { detached: true, cwd: '/', env: {}, stdio: 'ignore' });
    const group = (signal: NodeJS.Signals | 0) => process.kill(-chain.pid!, signal);
    try {
      while (!existsSync(beat)) await wait(5);
      const ended = await endJobProcesses(gitDir, folderId(gitDir));
      assert.ok(ended.length > 0);
      const { size } = statSync(beat);
      assert.ok(size < 2000, 'it was ended before its own end');
      await wait(100);
      assert.equal(statSync(beat).size, size, 'nothing of the job writes any more');
      assert.throws(() => group(0), /ESRCH/, 'nothing of its group is left');
    } finally {
      try {
        group('SIGKILL');
      } catch {
        /* nothing left of it */
      }
    }
  });

  it('says it cannot tell for a folder in a temp folder, which agy leaves writable', async () => {
    const gitDir = join(tmpdir(), 'job.git');
    await assert.rejects(endJobProcesses(gitDir, folderId(tmpdir())), /cannot tell .*temp folder/);
  });

  it('says it cannot tell when its control cannot start, as with no file number left', async () => {
    const { gitDir } = folders();
    // What Node gives then: no pid, no streams, and the error a moment later.
    mock.method(childProcess, 'spawn', () => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: -24, signalCode: null });
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
      return child;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(endJobProcesses(gitDir, folderId(gitDir)), /cannot tell .*its control did not start/);
      await wait(20);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  it('says it cannot tell when the job deleted the lent folder, or put another in its place', async () => {
    for (const swap of [false, true]) {
      const { root, gitDir } = folders();
      const id = folderId(gitDir);
      await running(gitDir);
      if (swap) {
        renameSync(gitDir, join(root, 'moved'));
        mkdirSync(gitDir);
      } else rmSync(gitDir, { recursive: true });
      await assert.rejects(endJobProcesses(gitDir, id), /cannot tell whether the job left a process running/);
    }
  });
});

it('B-493-T10: says it cannot tell where there is no macOS sandbox to ask', { skip: !skip }, async () => {
  await assert.rejects(endJobProcesses('/nowhere/job.git', 'x'), /cannot tell whether the job left a process running/);
});
