// B-591: a stop signals only what the agent started. The process table and the signals are invented here: `ps` is a
// script that prints a file, `process.kill` only notes what it is asked, so nothing on this machine is signalled.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { endAgent, isRunning, listProcesses } from '../src/process-tree.ts';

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

    it('B-493-T10: what came in a group of its own as the agent ended is named, never signalled', async () => {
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
          // There before, and one with a parent that is not the agent's.
          [FOREIGN, 1, FOREIGN, EARLY],
          [OTHER, FOREIGN, OTHER, now()],
        ]);
      });
      const end = await endAgent(m.child, 300, m.ps, () => endedAt);
      assert.deepEqual(end, { left: [], maybe: [STARTED], known: true });
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-493-T10: what began after the agent had ended is not named', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        m.table([[FOREIGN, 1, FOREIGN, LATE]]);
      });
      const end = await endAgent(m.child, 300, m.ps, () => (m.agent.exitCode === null ? undefined : at(EARLY)));
      assert.deepEqual(end, { left: [], maybe: [], known: true });
    });

    it('B-493-T10: with a process table that cannot be read, what is left is unknown', async () => {
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      m.table(null);
      m.onFirstSignal(() => (m.agent.exitCode = 0));
      assert.deepEqual(await endAgent(m.child, 300, m.ps), { left: [], maybe: [], known: false });
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-493-T10: a program that launchd started itself is not named, an orphan is', async () => {
      const EXTENSION = 5_000_005;
      const now = () => new Date().toUTCString().slice(5, 25);
      // The second question to `ps` is for the program's file.
      const m = machine(
        [[AGENT, 1, AGENT, EARLY]],
        `case "$*" in *comm*) echo '${STARTED} /bin/sh'; echo '${EXTENSION} /System/An Invented.appex/Contents/MacOS/Invented'; exit;; esac`,
      );
      const launchctl = join(dirs.at(-1)!, 'launchctl');
      const list = `PID\tStatus\tLabel\n-\t0\tcom.example.idle\n${FOREIGN}\t0\tcom.example.search-worker\n`;
      writeFileSync(launchctl, `#!/bin/sh\nprintf '${list}'\n`, { mode: 0o755 });
      let endedAt: number | undefined;
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        endedAt = Date.now();
        m.table([STARTED, FOREIGN, EXTENSION].map((pid): Row => [pid, 1, pid, now()]));
      });
      const end = await endAgent(m.child, 300, m.ps, () => endedAt, undefined, launchctl);
      assert.deepEqual(end, { left: [], maybe: [STARTED], known: true });
      assert.deepEqual(m.sent, [[-AGENT, 'SIGTERM']]);
    });

    it('B-493-T10: with a launchctl that fails, every program that can be meant is named', async () => {
      const now = () => new Date().toUTCString().slice(5, 25);
      const m = machine([[AGENT, 1, AGENT, EARLY]]);
      let endedAt: number | undefined;
      m.onFirstSignal(() => {
        m.agent.exitCode = 0;
        endedAt = Date.now();
        m.table([[STARTED, 1, STARTED, now()]]);
      });
      const end = await endAgent(m.child, 300, m.ps, () => endedAt, undefined, '/nonexistent/launchctl');
      assert.deepEqual(end, { left: [], maybe: [STARTED], known: true });
    });

    it(
      "B-493-T10: on macOS a new program of NERV's own parent is not named: only launchd takes in orphans",
      { skip: process.platform !== 'darwin' },
      async () => {
        const now = () => new Date().toUTCString().slice(5, 25);
        const nerv: Row[] = [
          [process.pid, process.ppid, process.pid, EARLY],
          [process.ppid, 1, process.ppid, EARLY],
        ];
        const m = machine([[AGENT, 1, AGENT, EARLY], ...nerv]);
        let endedAt: number | undefined;
        m.onFirstSignal(() => {
          m.agent.exitCode = 0;
          endedAt = Date.now();
          m.table([[FOREIGN, process.ppid, FOREIGN, now()], ...nerv]);
        });
        const end = await endAgent(m.child, 300, m.ps, () => endedAt);
        assert.deepEqual(end, { left: [], maybe: [], known: true });
      },
    );

    it('an agent that never started is not signalled', async () => {
      const m = machine([[FOREIGN, 1, FOREIGN, EARLY]]);
      await endAgent({ pid: undefined, exitCode: null, signalCode: null } as unknown as ChildProcess, 100, m.ps);
      assert.deepEqual(m.sent, []);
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
