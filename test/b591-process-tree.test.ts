// B-591: a stop signals only what the agent started. The process table and the signals are invented here: `ps` is a
// script that prints a file, `process.kill` only notes what it is asked, so nothing on this machine is signalled.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { endAgent } from '../src/process-tree.ts';

const AGENT = 5_000_001;
const [STARTED, OTHER, FOREIGN] = [5_000_002, 5_000_003, 5_000_004];
const EARLY = 'Tue Dec  1 10:00:00 2026';
const LATE = 'Tue Dec  1 10:30:00 2026';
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
    first?.();
    first = undefined;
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
      await endAgent(m.child, 300, m.ps, Date.parse(EARLY) + 60_000);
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
      await endAgent(m.child, 300, m.ps, Date.parse(EARLY) + 60_000);
      for (const signal of ['SIGTERM', 'SIGKILL'])
        assert.deepEqual(
          m.sent.filter(([, s]) => s === signal).map(([pid]) => pid),
          [STARTED, OTHER],
        );
    });

    it('an agent that never started is not signalled', async () => {
      const m = machine([[FOREIGN, 1, FOREIGN, EARLY]]);
      await endAgent({ pid: undefined, exitCode: null, signalCode: null } as unknown as ChildProcess, 100, m.ps);
      assert.deepEqual(m.sent, []);
    });
  },
);
