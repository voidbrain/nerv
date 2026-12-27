/**
 * F-174-T02: the pipe terminal host (docs/decisions/web-terminals.md, section 2): a child process that owns every pty
 * when launchd is not used (Linux, tests, non-default NERV_HOME). Shares PTY ownership with src/terminal-pty.ts.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killChild } from './kill-child.ts';
import { HANG_UP_MS, PtyPool, allowHelper, NODE_PTY_VERSION, terminalPackageInstalled } from './terminal-pty.ts';
import type { HostEvent, HostLink, HostRequest } from './terminals.ts';

export { allowHelper, NODE_PTY_VERSION, terminalPackageInstalled };

const CHILD_FLAG = '--nerv-terminal-host';

/** Starts the pipe terminal host; `gone` is heard once, when the process has ended for any reason. */
export function startTerminalHost(hear: (event: HostEvent) => void): HostLink {
  const child = fork(fileURLToPath(import.meta.url), [CHILD_FLAG], {
    // Bytes stay bytes on the pipe; nothing a shell prints can reach NERV's log.
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv: [],
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  let gone = false;
  let onGone: () => void = () => {};
  const ended = new Promise<void>((done) => {
    onGone = done;
  });
  const end = () => {
    if (gone) return;
    gone = true;
    try {
      hear({ type: 'gone' });
    } finally {
      onGone();
    }
  };
  child.on('message', (message) => {
    const event = message as HostEvent | { type: 'log'; line: string };
    if (event.type === 'log') console.log(event.line);
    else if (event.type === 'data') hear({ ...event, data: Buffer.from(event.data) });
    else hear(event);
  });
  child.on('error', end);
  child.once('exit', end);
  let stopping: Promise<void> | undefined;
  return {
    send(message) {
      if (child.connected) child.send(message, () => {});
    },
    stop: () => {
      if (gone) return Promise.resolve();
      if (!stopping) {
        const hard = setTimeout(() => killChild(child, 'SIGKILL'), HANG_UP_MS * 2);
        if (child.connected) child.disconnect();
        // B-586-T04: wait for `ended` (error or exit), so stopping in the same tick as a failed start settles.
        stopping = ended.finally(() => clearTimeout(hard));
      }
      return stopping;
    },
  };
}

function runHost(): void {
  const say = (event: HostEvent | { type: 'log'; line: string }) => {
    if (process.connected) process.send!(event, undefined, undefined, () => {});
  };
  const pool = new PtyPool({ onEvent: say });
  // Requests for one terminal keep their order, also the ones that arrive while it opens.
  let turn = Promise.resolve();
  process.on('message', (message) => {
    turn = turn.then(async () => {
      const m = message as HostRequest;
      if (m.type === 'open') await pool.open(m);
      else if (m.type === 'input') pool.write(m.id, Buffer.from(m.data));
      else if (m.type === 'resize') pool.resize(m.id, m.cols, m.rows);
      else if (m.type === 'close') pool.close(m.id);
      else if (m.type === 'taken') pool.taken(m.id, m.bytes);
      else if (m.type === 'endAll') pool.hangUpAll();
    });
    turn = turn.catch(() => {});
  });
  // The service stopped or died: every shell goes with it.
  process.on('disconnect', () => {
    if (!pool.size) process.exit(0);
    pool.hangUpAll(() => process.exit(0));
  });
}

if (process.argv[2] === CHILD_FLAG && process.connected) runHost();
