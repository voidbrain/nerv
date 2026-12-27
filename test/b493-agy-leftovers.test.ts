// B-493-T10: NERV looks for what an agy job left running before it reads its lent Git folder. Found by its sandbox, which it
// cannot leave: here sandbox-exec stands in for agy's. Invented folders only.
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, describe, it, mock } from 'node:test';
import {
  clearMarks,
  findJobProcesses,
  lookAgain,
  markJob,
  openLentFolder,
  type JobMark,
} from '../src/agy-leftovers.ts';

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
/** When a process started, as `ps` prints it in UTC: what a run writes in the note. */
const startText = (pid: number) =>
  execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
  }).trim();
/** The same as NERV keeps it: epoch ms (B-493-T15). */
const startOf = (pid: number) => Date.parse(`${startText(pid)} UTC`);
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

  // Review of #2607 at 15a7d54e: on a busy Mac one of these ended in nearly every look, and each began the count again.
  it('comes to an end beside programs that start and end all the time, and still finds one of the job', async () => {
    const mark = newMark();
    const busy = Array.from({ length: 12 }, () => {
      const script = 'while kill -0 $1 2>/dev/null; do /usr/bin/true; done';
      const child = spawn('/bin/sh', ['-c', script, 'sh', String(process.pid)], { detached: true, stdio: 'ignore' });
      started.push(child);
      return child;
    });
    assert.deepEqual(await find(mark), []);
    const left = await running(profile(mark));
    assert.deepEqual(pids(await find(mark)), [left.pid]);
    assert.ok(busy.every(alive));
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

it('B-493-T10: says it could not check where there is no macOS sandbox to ask', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  t.after(() => Object.defineProperty(process, 'platform', platform));
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  await assert.rejects(
    findJobProcesses({ closed: '/nowhere/a', open: '/nowhere/b' }, []),
    /could not check whether something of the job still runs/,
  );
});

describe(
  'B-493-T10: after a NERV that was killed',
  { skip: process.platform === 'win32' && 'no coding job runs there' },
  () => {
    /** A program of this test's own that is over: its number stands for a NERV that was killed. */
    const gone = async () => {
      const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
      await once(child, 'exit');
      return child.pid!;
    };
    /** The mark of a job of the NERV with this number. */
    const markOf = (nerv: number) => {
      const mark = newMark();
      const dir = dirname(mark.closed).replace(`-${process.pid}-`, `-${nerv}-`);
      return {
        closed: mark.closed.replace(dirname(mark.closed), dir),
        open: mark.open.replace(dirname(mark.open), dir),
      };
    };

    it("looks again at each job it was cut off in, tells the owner what still runs, and leaves another NERV's alone", async () => {
      const repo = mkdtempSync(join(tmpdir(), 'nerv-look-again-'));
      const note = (name: string) => join(repo, '.git', 'worktrees', name, 'nerv-job-runs.json');
      const [dead, other] = [await gone(), await running(null)];
      const marks = { 'job-runs': markOf(dead), 'job-over': markOf(dead), 'job-other': markOf(other.pid!) };
      const nerv = { pid: other.pid!, started: startOf(other.pid!) };
      for (const [name, mark] of Object.entries(marks)) {
        mkdirSync(dirname(note(name)), { recursive: true });
        const maker = name === 'job-other' ? nerv : { pid: dead, started: nerv.started };
        writeFileSync(note(name), `${JSON.stringify({ ...mark, nerv: maker })}\n`);
      }
      mkdirSync(dirname(note('job-broken')), { recursive: true });
      writeFileSync(note('job-broken'), '{');
      mkdirSync(join(repo, '.git', 'worktrees', 'job-none'));
      const told: string[] = [];
      try {
        await lookAgain(
          [join(repo, 'no-such-repository'), repo],
          (line) => told.push(line),
          async (mark) => {
            assert.notEqual(mark.closed, marks['job-other'].closed, 'the job of a NERV that runs');
            clearMarks(); // another job that starts meanwhile
            assert.ok(existsSync(join(mark.closed, 'file')) && existsSync(join(mark.open, 'file')));
            return mark.closed === marks['job-runs'].closed ? [{ pid: 4242, name: 'invented' }] : [];
          },
        );
        assert.equal(told.length, 2, told.join('\n'));
        assert.ok(
          told.some((l) => /job-runs.*something of the job still runs: invented \(pid 4242\)/.test(l)),
          told[0],
        );
        assert.ok(told.some((l) => l.includes('job-broken')));
        const left = ['job-runs', 'job-over', 'job-other', 'job-broken'].filter((name) => existsSync(note(name)));
        assert.deepEqual(left, ['job-runs', 'job-other', 'job-broken']);
        for (const { closed } of Object.values(marks)) assert.equal(existsSync(dirname(closed)), false);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });

    /** A repository with one job's worktree and the note of that job, from a NERV with this start. */
    const noted = async (nerv: { pid: number; started: number }, runs: string[] = []) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-note-')));
      const admin = join(root, 'alpha', '.git', 'worktrees', 'job-one');
      const worktree = join(root, 'alpha.worktrees', 'job-one');
      for (const dir of [admin, worktree]) mkdirSync(dir, { recursive: true });
      const file = join(admin, 'nerv-job-runs.json');
      const text = [JSON.stringify({ ...markOf(nerv.pid), nerv }), ...runs, ''].join('\n');
      writeFileSync(file, text);
      return { root, repo: join(root, 'alpha'), worktree, file, text };
    };

    // Review of #2607 at 86704910: agy itself runs outside its sandbox, so nothing marks it.
    it('sees an agy that waits with no command running, by its number and its start, never by the number alone', async () => {
      const agy = await running(null);
      const started = startText(agy.pid!);
      const over = `${await gone()} ${started}`;
      const n = await noted({ pid: await gone(), started: 0 }, [over, `${agy.pid} ${started}`]);
      const again = await noted({ pid: await gone(), started: 0 }, [over, `${agy.pid} Thu Jan  1 00:00:00 1970`]);
      try {
        const told: string[] = [];
        await lookAgain(
          [n.repo, again.repo],
          (line) => told.push(line),
          async () => [],
        );
        assert.equal(told.length, 1, told.join('\n'));
        assert.match(told[0]!, new RegExp(`something of the job still runs: agy \\(pid ${agy.pid}\\)`));
        assert.equal(readFileSync(n.file, 'utf8'), n.text);
        assert.equal(existsSync(again.file), false, "another program has the number: that is not the job's agy");
        await assert.rejects(
          openLentFolder(n.worktree, async () => []),
          /still runs: agy/,
        );
        agy.kill('SIGKILL');
        await once(agy, 'exit');
        await openLentFolder(n.worktree, async () => []);
        assert.equal(existsSync(n.file), false);
      } finally {
        for (const { root } of [n, again]) rmSync(root, { recursive: true, force: true });
      }
    });

    it("looks for a job when another program has the dead NERV's number, and tells the owner", async () => {
      const other = await running(null);
      const n = await noted({ pid: other.pid!, started: 0 });
      try {
        const told: string[] = [];
        await lookAgain(
          [n.repo],
          (line) => told.push(line),
          async () => [{ pid: 4242, name: 'invented' }],
        );
        assert.match(told.join('\n'), /job-one in alpha was cut off: something of the job still runs: invented/);
      } finally {
        rmSync(n.root, { recursive: true, force: true });
      }
    });

    it('leaves the mark of a job that still goes on, also when ps does not say who runs', async () => {
      const mark = newMark();
      const n = await noted({ pid: process.pid, started: startOf(process.pid) });
      const { nerv } = JSON.parse(n.text) as { nerv: object };
      writeFileSync(n.file, `${JSON.stringify({ closed: mark.closed, open: mark.open, nerv })}\n`);
      try {
        await openLentFolder(n.worktree, async () => [{ pid: 4242, name: 'invented' }]).catch(() => undefined);
        assert.ok(existsSync(join(mark.closed, 'file')), 'the running job still needs its mark');
        const told: string[] = [];
        mock.method(childProcess, 'execFile', (...call: unknown[]) =>
          (call.at(-1) as (e: Error) => void)(new Error('no ps')),
        );
        syncBuiltinESMExports();
        await lookAgain(
          [n.repo],
          (line) => told.push(line),
          async () => assert.fail('it must not look'),
        );
        assert.match(told.join('\n'), /could not look for what Antigravity's job-one/);
        assert.ok(existsSync(n.file));
      } finally {
        mock.restoreAll();
        syncBuiltinESMExports();
        rmSync(n.root, { recursive: true, force: true });
      }
    });

    // Review of #2607 at c6809f3b.
    it('keeps the worktree closed by a line that is not whole, and says so', async () => {
      const agy = await running(null);
      const whole = `${agy.pid} ${startText(agy.pid!)}`;
      const nerv = { pid: await gone(), started: 0 };
      const cut = [`${agy.pid} Thu Dec 24`, whole.slice(0, -1), whole.slice(0, -2), `${agy.pid} Thu Dec 24${whole}`];
      const notes = [];
      for (const line of cut) notes.push(await noted(nerv, [line]));
      const noEnd = await noted(nerv, [whole]);
      noEnd.text = noEnd.text.trimEnd();
      writeFileSync(noEnd.file, noEnd.text);
      notes.push(noEnd);
      try {
        for (const n of notes) {
          const said = /cannot read its note .*nerv-job-runs\.json, so the worktree stays closed/;
          await assert.rejects(
            openLentFolder(n.worktree, async () => []),
            said,
            n.text,
          );
          const told: string[] = [];
          await lookAgain(
            [n.repo],
            (line) => told.push(line),
            async () => [],
          );
          assert.match(told.join('\n'), said);
          assert.equal(readFileSync(n.file, 'utf8'), n.text);
        }
      } finally {
        for (const { root } of notes) rmSync(root, { recursive: true, force: true });
      }
    });

    it('starts no job beside a run that was noted during the look', async () => {
      const agy = await running(null);
      const line = `${agy.pid} ${startText(agy.pid!)}\n`;
      const n = await noted({ pid: await gone(), started: 0 });
      try {
        const during = async () => {
          if (readFileSync(n.file, 'utf8') === n.text) writeFileSync(n.file, n.text + line);
          return [];
        };
        await assert.rejects(openLentFolder(n.worktree, during), new RegExp(`still runs: agy \\(pid ${agy.pid}\\)`));
        assert.equal(readFileSync(n.file, 'utf8'), n.text + line);
        agy.kill('SIGKILL');
        await once(agy, 'exit');
        await openLentFolder(n.worktree, during);
        assert.equal(existsSync(n.file), false);
      } finally {
        rmSync(n.root, { recursive: true, force: true });
      }
    });

    it('takes away only the note it looked for', async () => {
      const n = await noted({ pid: await gone(), started: 0 });
      try {
        await lookAgain(
          [n.repo],
          () => undefined,
          async () => {
            writeFileSync(n.file, `${n.text}77 a run that began meanwhile\n`);
            return [];
          },
        );
        assert.equal(readFileSync(n.file, 'utf8'), `${n.text}77 a run that began meanwhile\n`);
      } finally {
        rmSync(n.root, { recursive: true, force: true });
      }
    });

    it("lets NERV's start and a new job look at one note in turn", { skip }, async () => {
      for (let i = 0; i < 3; i++) {
        const n = await noted({ pid: await gone(), started: 0 });
        let looks = 0;
        // As the real search over the whole machine: a look at the same time would find the other one's control.
        const alone = async (mark: JobMark) => {
          assert.equal(++looks, 1, 'one look at a time');
          const left = await find(mark);
          looks--;
          return left;
        };
        try {
          const told: string[] = [];
          await Promise.all([
            lookAgain([n.repo], (line) => told.push(line), alone),
            openLentFolder(n.worktree, alone),
            lookAgain([n.repo], (line) => told.push(line), alone),
          ]);
          assert.deepEqual(told, []);
          assert.equal(existsSync(n.file), false);
        } finally {
          rmSync(n.root, { recursive: true, force: true });
        }
      }
    });

    it('removes the marks of a NERV that is gone, and none of one that runs', async () => {
      const [dead, other] = [markOf(await gone()), markOf((await running(null)).pid!)];
      const mine = newMark();
      const hourAgo = Date.now() / 1000 - 3600;
      for (const mark of [dead, other]) {
        mkdirSync(mark.closed, { recursive: true });
        utimesSync(dirname(mark.closed), hourAgo, hourAgo);
      }
      try {
        clearMarks();
        assert.equal(existsSync(dirname(dead.closed)), false);
        assert.ok(existsSync(other.closed) && existsSync(mine.closed));
      } finally {
        for (const mark of [dead, other]) rmSync(dirname(mark.closed), { recursive: true, force: true });
      }
    });
  },
);
