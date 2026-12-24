// B-493-T10: NERV looks for what an agy job left running before it reads its lent Git folder. Found by its sandbox, which it
// cannot leave: here sandbox-exec stands in for agy's. Invented folders only.
import assert from 'node:assert/strict';
import childProcess, { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, describe, it, mock } from 'node:test';
import { findJobProcesses, markJob, type JobMark } from '../src/agy-leftovers.ts';

const skip = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec';
const started: ChildProcess[] = [];
const marks: ReturnType<typeof markJob>[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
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
/** Only what this test started is looked at. */
const find = (mark: JobMark) =>
  findJobProcesses(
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

const pids = (left: { pid: number }[]) => left.map((p) => p.pid).toSorted((a, b) => a - b);

describe('B-493-T10: findJobProcesses', { skip }, () => {
  it("finds each process with the job's mark and no other, by pid and name, and ends none", async () => {
    const [mark, other] = [newMark(), newMark()];
    const closedAll = '(version 1)(allow default)(deny file-read* (subpath "/Users/Shared"))';
    // Review of #2607, point 2: a rule by name pattern, as another program may have.
    const byName = '(version 1)(allow default)(deny file-read* (regex #"/(closed|open)"))';
    const sandboxes = [profile(mark), profile(mark), profile(other), closedAll, byName, null];
    const all = await Promise.all(sandboxes.map(running));
    const left = await find(mark);
    assert.deepEqual(pids(left), pids([all[0], all[1]] as { pid: number }[]));
    assert.deepEqual([...new Set(left.map((p) => p.name))], ['cat']);
    assert.ok(all.every(alive));
  });

  // Review of #2607, point 1: macOS then refuses the folder to every process that has a sandbox.
  for (const [what, spoil] of [
    ['the closed folder is gone', (mark: JobMark) => rmSync(mark.closed, { recursive: true })],
    ['the file in it is gone', (mark: JobMark) => rmSync(join(mark.closed, 'file'))],
    ['the closed folder lost its rights', (mark: JobMark) => chmodSync(mark.closed, 0)],
    ['the open folder is gone', (mark: JobMark) => rmSync(mark.open, { recursive: true })],
  ] as const)
    it(`says that it could not check, and names no other program, when ${what}`, async () => {
      const mark = newMark();
      const bystander = await running('(version 1)(allow default)');
      spoil(mark);
      try {
        await assert.rejects(find(mark), (e: Error) => {
          assert.match(e.message, /could not check .*mark/);
          assert.ok(!e.message.includes(String(bystander.pid)));
          return true;
        });
      } finally {
        chmodSync(dirname(mark.closed), 0o700);
        if (existsSync(mark.closed)) chmodSync(mark.closed, 0o700);
      }
      assert.ok(alive(bystander));
    });

  // Review of #2607: sandbox-exec keeps the number of the process that starts it.
  it('finds a process that entered the sandbox after it was first asked about', async () => {
    const mark = newMark();
    const first = await running(profile(mark));
    // It enters once the first is gone, which this test ends after the first looks.
    const script = 'while kill -0 $1 2>/dev/null; do :; done; exec /usr/bin/sandbox-exec -p "$2" /bin/cat';
    const late = spawn('/bin/sh', ['-c', script, 'sh', String(first.pid), profile(mark)], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    started.push(late);
    const left = find(mark);
    await wait(1500);
    first.kill('SIGKILL');
    assert.deepEqual(pids(await left), [late.pid]);
  });

  it('finds nothing when the last one ends while it looks', async () => {
    const mark = newMark();
    const last = await running(profile(mark));
    const left = find(mark);
    await wait(1000);
    last.kill('SIGKILL');
    assert.deepEqual(await left, []);
  });

  // A program that ends while NERV asks about it: 400 of them one after the other, about 2 s, then the shell ends.
  it('never takes a program that just ends for one of the job', async () => {
    const script = 'i=0; while [ $i -lt 400 ]; do /usr/bin/true; i=$((i+1)); done';
    started.push(spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }));
    assert.deepEqual(await find(newMark()), []);
  });

  // The stand-in ends by itself after 1,000 moves (about 10 s), and its group is ended after the test.
  it('finds a process that keeps moving on to a child of its own', async () => {
    const mark = newMark();
    const script = 'for (1 .. 1000) { exit if fork; select(undef, undef, undef, 0.01) }';
    const args = ['-p', profile(mark), '/usr/bin/perl', '-e', script];
    const chain = spawn('/usr/bin/sandbox-exec', args, { detached: true, cwd: '/', env: {}, stdio: 'ignore' });
    started.push(chain);
    try {
      assert.ok((await find(mark)).length > 0);
    } finally {
      try {
        process.kill(-chain.pid!, 'SIGKILL');
      } catch {
        /* nothing left of it */
      }
    }
  });

  it('says it could not check when its control cannot start, as with no file number left', async () => {
    const mark = newMark();
    // What Node gives then: no pid, no streams, and the error a moment later.
    mock.method(childProcess, 'spawn', () => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: -24, signalCode: null });
      process.nextTick(() => child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })));
      return child;
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(find(mark), /could not check .*its control did not start/);
      await wait(20);
    } finally {
      mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
});

it('B-493-T10: says it could not check where there is no macOS sandbox to ask', { skip: !skip }, async () => {
  await assert.rejects(
    findJobProcesses({ closed: '/nowhere/a', open: '/nowhere/b' }, []),
    /could not check whether something of the job still runs/,
  );
});
