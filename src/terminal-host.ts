/**
 * F-174-T02: the terminal host (docs/decisions/web-terminals.md, section 2): a child process that owns every pty, so a
 * crash in the native part ends the terminals and never the service. It speaks to the service over the pipe it was
 * started with, which no other program can open, and ends with it. `node-pty` is an optional package: without it only
 * the terminals are off. This file is both sides: `startTerminalHost` in the service, the rest in the child.
 */
import { fork, spawnSync } from 'node:child_process';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HostEvent, HostLink, HostRequest } from './terminals.ts';

/** package.json holds the same exact version (checked by test/terminal-host.test.ts through `allowHelper`). */
export const NODE_PTY_VERSION = '1.1.0';
const CHILD_FLAG = '--nerv-terminal-host';
/** Output the service has not taken over yet: above the first the pty waits, below the second it is read again. */
const HOLD = 512 * 1024;
const GO_ON = 128 * 1024;
const HANG_UP_MS = 1500;

/** The part of node-pty NERV uses; its own types are missing where the package is. */
interface Pty {
  readonly pid: number;
  /** The terminal's device, `/dev/ttys001`. */
  readonly ptsName: string;
  onData(hear: (data: Buffer) => void): void;
  onExit(hear: (e: { exitCode: number; signal?: number }) => void): void;
  write(data: Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
}
interface NodePty {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string>; encoding: null },
  ): Pty;
}

/**
 * node-pty 1.1.0 ships its macOS helper without the permission to run, so every terminal would fail. Sets it on that one
 * file, only when it is a regular file inside the expected package and version; returns the line for the log when it did.
 */
export function allowHelper(packageFolder: string): string | undefined {
  const root = realpathSync(packageFolder);
  const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  if (name !== 'node-pty' || version !== NODE_PTY_VERSION)
    throw new Error(`expected node-pty ${NODE_PTY_VERSION}, found ${String(name)} ${String(version)}`);
  const helper = join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
  if (!realpathSync(dirname(helper)).startsWith(root + sep))
    throw new Error('node-pty: the helper is outside its package');
  // Opened without following a link, and changed through the same handle: the file checked is the file changed.
  const fd = openSync(helper, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('node-pty: its helper is not a regular file');
    if (stat.mode & 0o100) return undefined;
    fchmodSync(fd, 0o755);
    return `Terminals: gave ${helper} the permission to run (node-pty ${NODE_PTY_VERSION} ships it without).`;
  } finally {
    closeSync(fd);
  }
}

/** Whether the optional package is installed; it is loaded only in the host. */
export function terminalPackageInstalled(): boolean {
  try {
    createRequire(import.meta.url).resolve('node-pty/package.json');
    return true;
  } catch {
    return false;
  }
}

/** Starts the terminal host; `gone` is heard once, when the process has ended for any reason. */
export function startTerminalHost(hear: (event: HostEvent) => void): HostLink {
  const child = fork(fileURLToPath(import.meta.url), [CHILD_FLAG], {
    // Bytes stay bytes on the pipe; nothing a shell prints can reach NERV's log.
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv: [],
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  let gone = false;
  const end = () => {
    if (gone) return;
    gone = true;
    hear({ type: 'gone' });
  };
  child.on('message', (message) => {
    const event = message as HostEvent | { type: 'log'; line: string };
    if (event.type === 'log') console.log(event.line);
    else if (event.type === 'data') hear({ ...event, data: Buffer.from(event.data) });
    else hear(event);
  });
  child.once('error', end);
  child.once('exit', end);
  return {
    send(message) {
      if (child.connected) child.send(message, () => {});
    },
    stop: () =>
      new Promise<void>((done) => {
        if (gone) {
          done();
          return;
        }
        child.once('exit', () => done());
        const hard = setTimeout(() => child.kill('SIGKILL'), HANG_UP_MS * 2);
        child.once('exit', () => clearTimeout(hard));
        if (child.connected) child.disconnect();
      }),
  };
}

interface Running {
  pid: number;
  parent: number;
  tty: string;
  /** The process ID with its start time, so a reused ID is never taken for it. */
  key: string;
}
/** A pty with what still finds its processes once the shell is gone. */
interface Terminal {
  pty: Pty;
  tty: string;
  shell?: string;
}
function processes(): Running[] {
  const { stdout } = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty=,lstart='], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return (stdout ?? '').split('\n').flatMap((line) => {
    const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!found) return [];
    return [{ pid: Number(found[1]), parent: Number(found[2]), tty: found[3]!, key: `${found[1]} ${found[4]}` }];
  });
}
/**
 * What runs on this terminal: the shell, what descends from it, and what lost its parent there. The name of a closed
 * terminal is given to the next one that opens, whose shell has a living parent and so is not taken. A program that
 * left the terminal (`setsid`) is not found: a known limit.
 */
function onTerminal(all: Running[], { tty, shell }: Terminal): Running[] {
  const here = all.filter((p) => p.tty === tty);
  const found = here.filter((p) => p.key === shell || p.parent === 1);
  for (const p of found) found.push(...here.filter((x) => x.parent === p.pid && !found.includes(x)));
  return found;
}
function signal(list: Running[], name: NodeJS.Signals): void {
  for (const { pid } of list)
    try {
      process.kill(pid, name);
    } catch {
      /* already gone */
    }
}

function runHost(): void {
  const say = (event: HostEvent | { type: 'log'; line: string }) => {
    if (process.connected) process.send!(event, undefined, undefined, () => {});
  };
  const ptys = new Map<string, Terminal & { held: number; waiting: boolean }>();
  /** Every terminal until what ran on it has ended, also after its shell exited. */
  const unfinished = new Set<Terminal>();
  let loaded: Promise<NodePty> | undefined;
  const load = async (): Promise<NodePty> => {
    // A name in a variable: the package is optional, so its types may be missing.
    const name = 'node-pty';
    const folder = dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));
    if (process.platform === 'darwin') {
      const line = allowHelper(folder);
      if (line) say({ type: 'log', line });
    }
    const module = (await import(name)) as NodePty & { default?: NodePty };
    return module.default ?? module;
  };
  /** Hangs up everything that runs in these terminals, as closing a window does, then ends what ignored it. */
  const hangUp = (list: Terminal[], then?: () => void) => {
    const first = processes();
    const running = list.flatMap((terminal) => onTerminal(first, terminal));
    signal(running, 'SIGHUP');
    setTimeout(() => {
      // A second look: a hang-up handler may have started something.
      const now = processes();
      const known = new Set(running.map((p) => p.key));
      const left = new Set([...now.filter((p) => known.has(p.key)), ...list.flatMap((x) => onTerminal(now, x))]);
      signal([...left], 'SIGKILL');
      for (const terminal of list) unfinished.delete(terminal);
      then?.();
    }, HANG_UP_MS);
  };
  const open = async (m: Extract<HostRequest, { type: 'open' }>) => {
    try {
      loaded ??= load();
      const { spawn } = await loaded;
      const { cols, rows, cwd, env } = m;
      const pty = spawn(m.command[0]!, m.command.slice(1), {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env,
        encoding: null,
      });
      const shell = processes().find((p) => p.pid === pty.pid)?.key;
      const entry = { pty, tty: pty.ptsName.replace('/dev/', ''), ...(shell && { shell }), held: 0, waiting: false };
      ptys.set(m.id, entry);
      unfinished.add(entry);
      pty.onData((data) => {
        entry.held += data.length;
        say({ type: 'data', id: m.id, data });
        if (entry.held > HOLD && !entry.waiting) {
          entry.waiting = true;
          pty.pause();
        }
      });
      pty.onExit(({ exitCode, signal }) => {
        ptys.delete(m.id);
        // What the shell left running ends with its terminal, as in a closed window.
        hangUp([entry]);
        say({ type: 'exit', id: m.id, code: signal ? 128 + signal : exitCode });
      });
      say({ type: 'opened', id: m.id });
    } catch (e) {
      loaded = undefined;
      const why = e instanceof Error ? e.message.split('\n')[0]! : String(e);
      say({ type: 'failed', id: m.id, error: `Terminals are off on this base: ${why}` });
    }
  };
  // Requests for one terminal keep their order, also the ones that arrive while it opens.
  let turn = Promise.resolve();
  process.on('message', (message) => {
    turn = turn.then(async () => {
      const m = message as HostRequest;
      if (m.type === 'open') {
        await open(m);
        return;
      }
      const entry = ptys.get(m.id);
      if (!entry) return;
      if (m.type === 'input') entry.pty.write(Buffer.from(m.data));
      else if (m.type === 'resize') entry.pty.resize(m.cols, m.rows);
      else if (m.type === 'close') hangUp([entry]);
      else {
        entry.held = Math.max(0, entry.held - m.bytes);
        if (entry.waiting && entry.held < GO_ON) {
          entry.waiting = false;
          entry.pty.resume();
        }
      }
    });
    turn = turn.catch(() => {});
  });
  // The service stopped or died: every shell goes with it.
  process.on('disconnect', () => {
    if (!unfinished.size) process.exit(0);
    hangUp([...unfinished], () => process.exit(0));
  });
}

if (process.argv[2] === CHILD_FLAG && process.connected) runHost();
