// B-493-T10: what an agy job left running is ended before NERV reads its lent Git folder. Found by its sandbox, which it
// cannot leave: here sandbox-exec stands in for agy's. Invented folders only.
import assert from 'node:assert/strict';
import childProcess, { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, describe, it, mock } from 'node:test';
import { endJobProcesses, markJob, type JobMark } from '../src/agy-leftovers.ts';
import { folderOutsideTemp } from './fixtures/outside-temp.ts';

const skip = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec';
const dirs: string[] = [];
const started: ChildProcess[] = [];
const marks: ReturnType<typeof markJob>[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  for (const mark of marks.splice(0)) mark.remove();
});
const newMark = () => {
  const mark = markJob();
  marks.push(mark);
  return mark;
};
const profile = (mark: JobMark) => `(version 1)(allow default)(deny file-read* (subpath "${mark.closed}"))`;
/** Only what this test started is looked at, and may be ended. */
const end = (mark: JobMark) =>
  endJobProcesses(
    mark,
    started.map((child) => child.pid!),
  );
const alive = (child: ChildProcess) => (child.exitCode ?? child.signalCode) === null;

/**
 * A process in a session of its own, with no variable, folder or open file that ties it to a job. It ends when it is
 * killed or this test's process is gone (its input closes), never by the clock.
 */
async function running(sandbox: string | null) {
  const cat = ['/bin/sh', '-c', 'echo up; exec /bin/cat'];
  const [file, ...args] = sandbox ? ['/usr/bin/sandbox-exec', '-p', sandbox, ...cat] : cat;
  const child = spawn(file!, args, { detached: true, cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => undefined);
  started.push(child);
  await once(child.stdout, 'data');
  return child;
}

describe('B-493-T10: endJobProcesses', { skip }, () => {
  it("ends each process with the job's mark, and no other", async () => {
    const [mark, other] = [newMark(), newMark()];
    const sandboxes = [
      profile(mark),
      profile(mark),
      profile(other),
      '(version 1)(allow default)(deny file-read* (subpath "/Users/Shared"))',
      null,
    ];
    const [first, second, elsewhere, closed, free] = await Promise.all(sandboxes.map(running));
    const gone = Promise.all([once(first!, 'exit'), once(second!, 'exit')]);
    const ended = await end(mark);
    assert.deepEqual(
      ended.toSorted((a, b) => a - b),
      [first!.pid!, second!.pid!].toSorted((a, b) => a - b),
    );
    await gone;
    assert.ok(alive(elsewhere!), "another job's process runs on");
    assert.ok(alive(closed!), 'one that may read neither folder runs on');
    assert.ok(alive(free!), 'a process with no sandbox runs on');
  });

  // Review of #2607, point 1: found by what it may write, a bystander matched once the job had moved its folder there.
  it("ends no other process when the job moved its lent folder into that one's folder", async () => {
    const root = folderOutsideTemp('b493t10');
    dirs.push(root);
    for (const dir of ['repos', 'theirs', 'repos/job.git']) mkdirSync(join(root, dir));
    const mark = newMark();
    const writes = (dir: string) => `(deny file-write*)(allow file-write* (subpath "${join(root, dir)}"))`;
    const job = await running(profile(mark) + writes('repos/job.git'));
    const bystander = await running(`(version 1)(allow default)${writes('theirs')}`);
    renameSync(join(root, 'repos/job.git'), join(root, 'theirs/job.git'));
    symlinkSync(join(root, 'theirs/job.git'), join(root, 'repos/job.git'));
    assert.deepEqual(await end(mark), [job.pid]);
    assert.ok(alive(bystander));
  });

  it('ends nothing and says so when a process with the mark is older than the job', async () => {
    const mark = newMark();
    const old = await running(profile(mark));
    await assert.rejects(end({ ...mark, since: Date.now() + 5000 }), /cannot tell .*is older/);
    assert.ok(alive(old));
  });

  it('ends nothing when macOS does not name its control', async () => {
    const mark = newMark();
    const job = await running(profile(mark));
    await assert.rejects(end({ ...mark, open: mark.closed }), /cannot tell .*did not name its control/);
    assert.ok(alive(job));
  });

  // Review of #2607, point 2: sandbox-exec keeps the number of the process that starts it.
  it('ends a process that entered the sandbox after it was first asked about', async () => {
    const mark = newMark();
    const first = await running(profile(mark));
    // It enters once the first is ended, so after the first look had begun.
    const script = 'while kill -0 $1 2>/dev/null; do :; done; exec /usr/bin/sandbox-exec -p "$2" /bin/cat';
    const late = spawn('/bin/sh', ['-c', script, 'sh', String(first.pid), profile(mark)], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    started.push(late);
    assert.deepEqual(await end(mark), [first.pid, late.pid]);
  });

  // A program that ends while NERV asks about it: 400 of them one after the other, about 2 s, then the shell ends.
  it('never takes a program that just ends for one of the job', async () => {
    const script = 'i=0; while [ $i -lt 400 ]; do /usr/bin/true; i=$((i+1)); done';
    started.push(spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }));
    assert.deepEqual(await end(newMark()), []);
  });

  // One short try: the stand-in ends by itself after 2,000 moves (about 20 s), and its group is ended after the test.
  it('ends a process that keeps moving on to a child of its own', async () => {
    const root = folderOutsideTemp('b493t10');
    dirs.push(root);
    const mark = newMark();
    const beat = join(root, 'beat');
    const script = `for (1 .. 2000) { exit if fork; open(F, '>>', '${beat}') or exit; print F 'x'; close F; select(undef, undef, undef, 0.01) }`;
    const args = ['-p', profile(mark), '/usr/bin/perl', '-e', script];
    const chain = spawn('/usr/bin/sandbox-exec', args, { detached: true, cwd: '/', env: {}, stdio: 'ignore' });
    started.push(chain);
    const group = (signal: NodeJS.Signals | 0) => process.kill(-chain.pid!, signal);
    try {
      while (!existsSync(beat)) await wait(5);
      const ended = await end(mark);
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

  it('says it cannot tell when its control cannot start, as with no file number left', async () => {
    const mark = newMark();
    // What Node gives then: no pid, no streams, and the error a moment later.
    mock.method(childProcess, 'spawn', () => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: -24, signalCode: null });
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
      return child;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(end(mark), /cannot tell .*its control did not start/);
      await wait(20);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
});

it('B-493-T10: says it cannot tell where there is no macOS sandbox to ask', { skip: !skip }, async () => {
  await assert.rejects(
    endJobProcesses({ closed: '/nowhere/a', open: '/nowhere/b', since: 0 }, []),
    /cannot tell whether the job left a process running/,
  );
});
