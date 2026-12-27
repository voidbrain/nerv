// B-591: a stop signals only what the agent started. The process table and the signals are invented here: `ps` is a
// script that prints a file, `process.kill` only notes what it is asked, so nothing on this machine is signalled.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { endAgent, isRunning, listProcesses, tiedToJob } from '../src/process-tree.ts';

const AGENT = 5_000_001;
const [STARTED, OTHER, FOREIGN] = [5_000_002, 5_000_003, 5_000_004];
const EARLY = 'Tue Dec  1 10:00:00 2026';
const LATE = 'Tue Dec  1 10:30:00 2026';
/** What `ps` printed, in UTC, as NERV keeps it. */
const at = (printed: string) => Date.parse(`${printed} UTC`);
const dirs: string[] = [];

afterEach(() => {
  mock.restoreAll();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** pid, parent, process group, start */
type Row = [number, number, number, string];

function machine(rows: Row[], check = '') {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-invented-ps-'));
  dirs.push(dir);
  const ps = join(dir, 'ps');
  const file = join(dir, 'table');
  writeFileSync(ps, `#!/bin/sh\n${check}\nexec cat '${file}'\n`);
  chmodSync(ps, 0o755);
  /** null: the table cannot be read any more. */
  const table = (now: Row[] | null) =>
    now ? writeFileSync(file, now.map((r) => r.join(' ')).join('\n') + '\n') : rmSync(file, { force: true });
  table(rows);
  const agent = { pid: AGENT, exitCode: null as number | null, signalCode: null };
  const sent: [number, string][] = [];
  let first: (() => void) | undefined;
  mock.method(process, 'kill', (pid: number, signal: string) => {
    sent.push([pid, signal]);
    const then = first;
    first = undefined;
    then?.();
    return true;
  });
  return {
    ps,
    agent,
    child: agent as unknown as ChildProcess,
    table,
    sent,
    onFirstSignal: (then: () => void) => (first = then),
  };
}

it(
  'B-493-T15: a start time stays the same moment when the time zone changes',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-invented-ps-'));
    dirs.push(dir);
    const ps = join(dir, 'ps');
    // As `ps` does: the time in the zone it is asked for, else in the machine's, here five hours behind.
    const row = "echo '7 1 7 Mon Jan  7";
    writeFileSync(ps, `#!/bin/sh\n[ "$TZ" = UTC ] && ${row} 08:00:00 2030' || ${row} 03:00:00 2030'\n`, {
      mode: 0o755,
    });
    const table = (await listProcesses(ps))!;
    assert.equal(isRunning(table, [7, Date.UTC(2030, 0, 7, 8)]), true);
    assert.equal(isRunning(table, [7, Date.UTC(2030, 0, 7, 3)]), false);
  },
);

describe(
  'B-591: a stop never signals a program the agent did not start',
  { skip: process.platform === 'win32' },
  () => {
    it("another program got the agent's number, and started a program of its own", async () => {
      const m = machine([
        [AGENT, 1, AGENT, EARLY],
        [STARTED, AGENT, STARTED, EARLY],
      ]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([
          [STARTED, 1, STARTED, EARLY],
          [AGENT, 1, AGENT, LATE],
          [FOREIGN, AGENT, AGENT, LATE],
        ]);
      });
      await endAgent(m.child, 300, m.ps);
      assert.deepEqual(m.sent[0], [-AGENT, 'SIGTERM']);
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGKILL'));
      assert.deepEqual([...new Set(m.sent.slice(1).map(([pid]) => pid))], [STARTED]);
    });

    it('another program got the number of one the agent had started', async () => {
      const m = machine([
        [AGENT, 1, AGENT, EARLY],
        [STARTED, AGENT, STARTED, EARLY],
      ]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([[STARTED, 1, STARTED, LATE]]);
      });
      await endAgent(m.child, 300, m.ps);
      assert.deepEqual(
        m.sent.filter(([, signal]) => signal !== 'SIGTERM'),
        [],
      );
    });

    it('the process table cannot be read once the agent has ended', async () => {
      const m = machine([
        [AGENT, 1, AGENT, EARLY],
        [STARTED, AGENT, STARTED, EARLY],
      ]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table(null);
      });
      await endAgent(m.child, 300, m.ps);
      assert.deepEqual(
        m.sent.filter(([, signal]) => signal !== 'SIGTERM'),
        [],
      );
    });

    it("another program had the agent's number, and left one in its group, before the stop", async () => {
      const m = machine([[FOREIGN, 1, AGENT, LATE]]);
      m.agent.exitCode = 0;
      await endAgent(m.child, 300, m.ps, () => at(EARLY) + 60_000);
      assert.deepEqual(m.sent, []);
    });

    it('what an agent that had ended left in its group is ended, with what that started since', async () => {
      // Start times are read in one language, whatever the owner's.
      const m = machine(
        [
          [STARTED, 1, AGENT, EARLY],
          [OTHER, STARTED, OTHER, LATE],
          [FOREIGN, 1, FOREIGN, EARLY],
        ],
        '[ "$LC_ALL" = C ] || exit 1',
      );
      m.agent.exitCode = 0;
      await endAgent(m.child, 300, m.ps, () => at(EARLY) + 60_000);
      for (const signal of ['SIGTERM', 'SIGKILL'])
        assert.deepEqual(
          m.sent.filter(([, s]) => s === signal).map(([pid]) => pid),
          [STARTED, OTHER],
        );
    });

    it("B-614: what the agent's group got after the last look is ended", async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([
          [STARTED, 1, AGENT, EARLY],
          [FOREIGN, 1, FOREIGN, EARLY],
        ]);
      });
      await endAgent(m.child, 300, m.ps, () => (m.agent.exitCode === null ? undefined : at(EARLY) + 60_000));
      assert.deepEqual(m.sent[0], [-AGENT, 'SIGTERM']);
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGKILL'));
      assert.deepEqual([...new Set(m.sent.slice(1).map(([pid]) => pid))], [STARTED]);
    });

    it("B-614: what came to the agent's group once the agent was gone is another program's", async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([[FOREIGN, 1, AGENT, LATE]]);
      });
      await endAgent(m.child, 300, m.ps, () => (m.agent.exitCode === null ? undefined : at(EARLY) + 60_000));
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it("B-614: with another program at the agent's number, its group is that program's, whenever a process in it began", async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([
          [AGENT, 1, AGENT, LATE],
          [FOREIGN, 1, AGENT, EARLY],
        ]);
      });
      await endAgent(m.child, 300, m.ps, () => (m.agent.exitCode === null ? undefined : at(EARLY) + 60_000));
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-614: an agent that ignores SIGTERM starts a program in a group of its own just before SIGKILL', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.table([
          [AGENT, 1, AGENT, EARLY],
          [STARTED, AGENT, STARTED, EARLY],
        ]);
        m.onFirstSignal(() => {
          m.agent.exitCode = 0;
          m.table([[STARTED, 1, STARTED, EARLY]]);
        });
      });
      // Shorter than the time between two looks at the table.
      await endAgent(m.child, 50, m.ps);
      assert.deepEqual(m.sent.slice(0, 2), [
        [-AGENT, 'SIGTERM'],
        [-AGENT, 'SIGKILL'],
      ]);
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGKILL'));
    });

    it('B-614: the agent ends while the table is read, and another program had its number before the reading came', async () => {
      const m = machine([[FOREIGN, 1, AGENT, LATE]]);
      let endedAt: number | undefined = undefined;
      const stop = endAgent(m.child, 300, m.ps, () => endedAt);
      m.agent.exitCode = 0;
      endedAt = at(EARLY) + 60_000;
      await stop;
      assert.deepEqual(m.sent, []);
    });

    it('B-614: what was seen before is asked to end first, but not another program with its number', async () => {
      const m = machine([
        [AGENT, 1, AGENT, EARLY],
        [STARTED, 1, STARTED, EARLY],
        [OTHER, 1, OTHER, LATE],
      ]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([[STARTED, 1, STARTED, EARLY]]);
      });
      const seen: [number, number][] = [
        [STARTED, at(EARLY)],
        [OTHER, at(EARLY)],
      ];
      await endAgent(m.child, 300, m.ps, undefined, seen);
      assert.deepEqual(m.sent.slice(0, 2), [
        [-AGENT, 'SIGTERM'],
        [STARTED, 'SIGTERM'],
      ]);
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGKILL'));
      assert.ok(!m.sent.some(([pid]) => pid === OTHER));
    });

    it('B-493-T10: what came in a group of its own as the agent ended is named with a tie to the job only, never signalled', async () => {
      const now = () => new Date().toUTCString().slice(5, 25);
      const m = machine([
        [AGENT, 1, AGENT, EARLY],
        [FOREIGN, 1, FOREIGN, EARLY],
      ]);
      let endedAt: number | undefined;
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        endedAt = Date.now();
        m.table([
          [STARTED, 1, STARTED, now()],
          // There before, and another program's orphan of the same moment.
          [FOREIGN, 1, FOREIGN, EARLY],
          [OTHER, 1, OTHER, now()],
        ]);
      });
      const asked: number[][] = [];
      const end = await endAgent(
        m.child,
        300,
        m.ps,
        () => endedAt,
        undefined,
        async (pids) => {
          asked.push(pids);
          return new Set([STARTED, FOREIGN]);
        },
      );
      assert.deepEqual(end, { left: [], maybe: [STARTED], known: true });
      assert.deepEqual(asked, [[STARTED, OTHER]]);
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-493-T10: what began after the agent had ended is not named', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([[FOREIGN, 1, FOREIGN, LATE]]);
      });
      const endedAt = () => (m.agent.exitCode === null ? undefined : at(EARLY));
      const end = await endAgent(m.child, 300, m.ps, endedAt, undefined, async (pids) => new Set(pids));
      assert.deepEqual(end, { left: [], maybe: [], known: true });
    });

    it('B-493-T10: with a process table that cannot be read, what is left is unknown', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.table(null);
      m.onFirstSignal(() => (m.agent.exitCode = 0));
      assert.deepEqual(await endAgent(m.child, 300, m.ps), { left: [], maybe: [], known: false });
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-493-T10: a table printed before the agent ended, but read after, does not hide what came at its end', async () => {
      // Once `slow` is there, it prints the table, says so and only then ends.
      const m = machine(
        [[AGENT, 1, AGENT, EARLY]],
        `d=$(dirname "$0"); if [ -e "$d/slow" ]; then cat "$d/table"; : > "$d/asked"; sleep 0.5; exit; fi`,
      );
      const [slow, asked] = ['slow', 'asked'].map((name) => join(dirs.at(-1)!, name)) as [string, string];
      let endedAt: number | undefined;
      m.onFirstSignal(() => {
        writeFileSync(slow, '');
        const wait = setInterval(() => {
          if (!existsSync(asked)) return;
          clearInterval(wait);
          rmSync(slow);
          m.table([[STARTED, 1, STARTED, new Date().toUTCString().slice(5, 25)]]);
          m.agent.exitCode = 0;
          endedAt = Date.now();
        }, 5);
      });
      const end = await endAgent(
        m.child,
        5000,
        m.ps,
        () => endedAt,
        undefined,
        async (pids) => new Set(pids),
      );
      assert.deepEqual(end, { left: [], maybe: [STARTED], known: true });
    });

    it('B-493-T10: when nothing tells whose it is because it could not be asked, that is unknown', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      let endedAt: number | undefined;
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        endedAt = Date.now();
        m.table([[STARTED, 1, STARTED, new Date().toUTCString().slice(5, 25)]]);
      });
      const end = await endAgent(
        m.child,
        300,
        m.ps,
        () => endedAt,
        undefined,
        async () => null,
      );
      assert.deepEqual(end, { left: [], maybe: [], known: false });
    });

    it('an agent that never started is not signalled', async () => {
      const m = machine([[FOREIGN, 1, FOREIGN, EARLY]]);
      await endAgent({ pid: undefined, exitCode: null, signalCode: null } as unknown as ChildProcess, 100, m.ps);
      assert.deepEqual(m.sent, []);
    });

    for (const [what, pid, utc, local, signalled] of [
      ['before its end is ended', STARTED, 'Sun Oct 25 00:30:00 2026', 'Sun Oct 25 02:30:00 2026', true],
      ['after its end is left alone', FOREIGN, 'Sun Oct 25 01:30:00 2026', 'Sun Oct 25 00:30:00 2026', false],
    ] as const)
      it(`B-614-T04: start times are compared in UTC when summer time ends: ${what}`, async () => {
        // 2026-10-25 01:00 UTC: the hour 02:00-03:00 comes twice in Europe/Rome (00:30 UTC and 01:30 UTC).
        const ended = Date.UTC(2026, 9, 25, 1, 0, 0);
        const m = machine(
          [],
          '[ "$LC_ALL" = C ] || exit 1\n' +
            `[ "$TZ" = UTC ] && t='${utc}' || t='${local}'\n` +
            `echo "${pid} 1 ${AGENT} $t"\nexit 0`,
        );
        m.agent.exitCode = 0;
        await endAgent(m.child, 300, m.ps, () => ended);
        if (signalled) {
          assert.ok(m.sent.some(([p, signal]) => p === pid && signal === 'SIGTERM'));
          assert.ok(m.sent.some(([p, signal]) => p === pid && signal === 'SIGKILL'));
          assert.deepEqual([...new Set(m.sent.map(([p]) => p))], [pid]);
        } else assert.equal(m.sent.length, 0);
      });

    it("B-614-T04: an agent ending during the first look is known as NERV's child", async () => {
      const marker = mkdtempSync(join(tmpdir(), 'nerv-b614-first-'));
      dirs.push(marker);
      const seen = join(marker, 'seen');
      // After the first look, the agent is gone and what it started has init as its parent.
      const after = `${STARTED} 1 ${STARTED} ${EARLY}\\n${FOREIGN} 1 ${FOREIGN} ${EARLY}\\n`;
      const m = machine(
        [
          [AGENT, process.pid, AGENT, EARLY],
          [STARTED, AGENT, STARTED, EARLY],
          [FOREIGN, 1, FOREIGN, EARLY],
        ],
        `if [ -f '${seen}' ]; then printf '${after}'; exit 0; fi\n: > '${seen}'`,
      );
      let endedAt: number | undefined = undefined;
      const stop = endAgent(m.child, 300, m.ps, () => endedAt);
      m.agent.exitCode = 0;
      endedAt = at(EARLY) + 60_000;
      await stop;
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGTERM'));
      assert.ok(m.sent.some(([pid, signal]) => pid === STARTED && signal === 'SIGKILL'));
      assert.deepEqual([...new Set(m.sent.map(([pid]) => pid))], [STARTED]);
    });

    for (const [label, root, end] of [
      ["not NERV's child", [AGENT, 1, AGENT, EARLY], at(EARLY) + 60_000],
      ['started after its end', [AGENT, process.pid, AGENT, LATE], at(EARLY) + 60_000],
      ['end time unknown', [AGENT, process.pid, AGENT, EARLY], undefined],
    ] as [string, Row, number | undefined][])
      it(`B-614-T04: an ended agent in the first look is not taken (${label})`, async () => {
        const m = machine([root, [FOREIGN, AGENT, FOREIGN, root[3]]]);
        let endedAt: number | undefined = undefined;
        const stop = endAgent(m.child, 300, m.ps, () => endedAt);
        m.agent.exitCode = 0;
        endedAt = end;
        await stop;
        assert.equal(m.sent.length, 0);
      });
  },
);

describe('B-614: a stop with real stand-in processes', { skip: process.platform === 'win32' }, () => {
  it('ends a child that starts between the last look and SIGTERM and ignores it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-late-child-'));
    dirs.push(dir);
    const file = (name: string) => join(dir, name);
    const script = (name: string, body: string) => {
      writeFileSync(file(name), `#!/bin/sh\n${body}\n`);
      chmodSync(file(name), 0o755);
      return file(name);
    };
    const child = script(
      'child',
      `trap '' TERM\necho $$ > '${file('new')}'\nmv '${file('new')}' '${file('pid')}'\nexec sleep 30`,
    );
    const agent = script('agent', `while [ ! -e '${file('go')}' ]; do sleep 0.05; done\n'${child}' &\nwait`);
    // The second look, the last one before the signal, is as it was before the child came.
    const ps = script(
      'ps',
      `table=$(/bin/ps "$@") || exit 1\nif [ ! -e '${file('one')}' ]; then : > '${file('one')}'\n` +
        `elif [ ! -e '${file('pid')}' ]; then : > '${file('go')}'; while [ ! -e '${file('pid')}' ]; do sleep 0.05; done; fi\necho "$table"`,
    );
    const proc = spawn(agent, { detached: true, stdio: 'ignore' });
    let endedAt: number | undefined;
    proc.once('exit', () => (endedAt = Date.now()));
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    const pid = () => (existsSync(file('pid')) ? Number(readFileSync(file('pid'), 'utf8')) : 0);
    try {
      await endAgent(proc, 1000, ps, () => endedAt);
      assert.ok(pid() > 0, 'the child came');
      assert.equal(alive(pid()), false, 'nothing stays behind');
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
      if (pid() > 0 && alive(pid())) process.kill(pid(), 'SIGKILL');
    }
  });
});

describe('B-493-T10: what ties a program to a job', { skip: process.platform === 'win32' }, () => {
  const mark = 'invented-mark-of-this-job';
  const folder = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-invented-tie-')));
    dirs.push(dir);
    return dir;
  };

  it('on Linux: the mark in its environment or a folder of the job, both from /proc', async () => {
    const [proc, job] = [folder(), folder()];
    const listed = (pid: number, env: string, cwd: string) => {
      mkdirSync(join(proc, String(pid)));
      writeFileSync(join(proc, String(pid), 'environ'), env);
      symlinkSync(cwd, join(proc, String(pid), 'cwd'));
    };
    listed(11, `HOME=/home/x\0NERV_JOB_RUN=${mark}\0`, '/');
    listed(12, 'HOME=/home/x\0', join(job, 'src'));
    listed(13, 'HOME=/home/x\0NERV_JOB_RUN=another\0', `${job}-2`);
    // 14 has ended.
    const tied = await tiedToJob([11, 12, 13, 14], { mark, folder: job }, '/nonexistent/ps', { proc });
    assert.deepEqual(tied, new Set([11, 12]));
  });

  it('on a Mac: the mark that ps shows, or the folder that lsof shows; unknown when one cannot be asked', async () => {
    const [bin, job] = [folder(), folder()];
    const [ps, lsof] = [join(bin, 'ps'), join(bin, 'lsof')];
    const env = `echo '   11 node x HOME=/home/x NERV_JOB_RUN=${mark}'; echo '   12 /bin/sleep 9'; echo '   13 node NERV_JOB_RUN=another'`;
    writeFileSync(ps, `#!/bin/sh\n${env}\nexit 1\n`, { mode: 0o755 });
    const row = (pid: number, cwd: string) => `p${pid}\\nfcwd\\nn${cwd}\\n`;
    const rows = row(11, '/') + row(12, job) + row(13, `${job}-2`);
    writeFileSync(lsof, `#!/bin/sh\nprintf '${rows}'\nexit 1\n`, { mode: 0o755 });
    assert.deepEqual(await tiedToJob([11, 12, 13, 14], { mark, folder: job }, ps, { lsof }), new Set([11, 12]));
    assert.equal(await tiedToJob([11], { mark, folder: job }, ps, { lsof: '/nonexistent/lsof' }), null);
  });

  it('on this machine: real programs, one with the mark elsewhere, one in the folder without it, one with neither', async () => {
    const [job, other] = [folder(), folder()];
    const start = (file: string, args: string[], cwd: string, env = {}) =>
      spawn(file, args, { cwd, env: { PATH: process.env.PATH, ...env }, stdio: 'ignore', detached: true });
    const wait = ['-e', 'setTimeout(() => {}, 20000)'];
    const programs = [
      start(process.execPath, wait, other, { NERV_JOB_RUN: mark }),
      start('/bin/sleep', ['20'], job),
      start('/bin/sleep', ['20'], other),
    ];
    try {
      await Promise.all(programs.map((p) => new Promise((ready) => p.once('spawn', ready))));
      const pids = programs.map((p) => p.pid!);
      assert.deepEqual(await tiedToJob(pids, { mark, folder: job }), new Set(pids.slice(0, 2)));
    } finally {
      for (const p of programs) p.kill('SIGKILL');
    }
  });
});
