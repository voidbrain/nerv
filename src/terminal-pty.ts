/**
 * Shared PTY ownership for both the pipe terminal host (src/terminal-host.ts) and the standalone socket host
 * (src/terminal-host-server.ts). Keeps `node-pty` optional and isolated from the service process.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';

/** package.json holds the same exact version (checked by test/terminal-host.test.ts through `allowHelper`). */
export const NODE_PTY_VERSION = '1.1.0';
/** Output the service has not taken over yet: above the first the pty waits, below the second it is read again. */
const HOLD = 512 * 1024;
const GO_ON = 128 * 1024;
export const HANG_UP_MS = 1500;
/** A program that starts or ends writes something: the one in front is looked up this long after. */
const FRONT_MS = 250;

/** The part of node-pty NERV uses; its own types are missing where the package is. */
export interface Pty {
  /** The terminal's device, `/dev/ttys001`. */
  readonly ptsName: string;
  /** The program in front, looked up when read. */
  readonly process: string;
  onData(hear: (data: Buffer) => void): void;
  onExit(hear: (e: { exitCode: number; signal?: number }) => void): void;
  write(data: Buffer): void;
  resize(cols: number, rows: number): void;
  pause(): void;
  resume(): void;
  kill(signal?: string): void;
}

export interface NodePty {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string>; encoding: null },
  ): Pty;
}

export type PtyPoolEvent =
  | { type: 'opened'; id: string }
  | { type: 'failed'; id: string; error: string }
  | { type: 'data'; id: string; data: Buffer }
  | { type: 'exit'; id: string; code: number }
  | { type: 'front'; id: string; name: string }
  | { type: 'log'; line: string };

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

/**
 * Runs the shell and stays behind it as the terminal's first process. macOS takes the terminal away from whatever is
 * left the moment that first process ends, and then nothing could find it: so no signal ends this one before the shell.
 * When the shell has gone, for any reason, it hangs up what still runs on the terminal, ends what ignored it, and passes
 * the shell's exit code on.
 *
 * F-174-T72: a killed host closes the terminal, and macOS tells only this first process. With nobody left to do it
 * (its parent is launchd, 1), it hangs up the others itself, at once: `trapsasync` is why this is zsh, which every Mac
 * has; in sh a trap waits for the shell to end. The work is a process
 * beside it, or the shell's exit code would be lost with the shell. It holds the terminal open, so its name can belong to no other one.
 * B-620: it is no job of this shell (`&!`): with `&`, a shell that the hang-up ended at that very moment left 1, not 129.
 */
const KEEPER_SHELL = '/bin/zsh';
const KEEPER = `zmodload zsh/system
setopt shwordsplit trapsasync
tty=$(/bin/ps -o tty= -p $$)
look() {
  left=
  for p in $(/bin/ps -t $tty -o pid=); do
    [ "$p" != $$ ] && [ "$p" != $sysparams[pid] ] && kill -0 "$p" 2>/dev/null && left="$left $p"
  done
}
finish() {
  look
  [ -n "$left" ] && kill -HUP $left 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do
    [ -n "$left" ] || break
    /bin/sleep 0.1
    look
  done
  [ -n "$left" ] && kill -KILL $left 2>/dev/null
}
alone() {
  for n in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    look
    [ -n "$left" ] || return
    if [ $(/bin/ps -o ppid= -p $$) -eq 1 ]; then
      finish
      return
    fi
    /bin/sleep 0.05
  done
}
trap 'alone &!' HUP
trap : INT QUIT TERM
unset SHLVL OLDPWD
"$@"
code=$?
trap '' HUP
finish
exit $code`;

/**
 * Signals everything on these terminals. A program that left its terminal by itself (`setsid`) is not found: a known
 * limit. The host holds each terminal until its keeper has ended, so no other program can have that name meanwhile.
 */
function signalTtys(ttys: string[], name: NodeJS.Signals): void {
  if (!ttys.length) return;
  const { stdout } = spawnSync('/bin/ps', ['-A', '-o', 'pid=,tty='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  for (const line of (stdout ?? '').split('\n')) {
    const [pid, tty] = line.trim().split(/\s+/);
    if (!tty || !ttys.includes(tty)) continue;
    try {
      process.kill(Number(pid), name);
    } catch {
      /* already gone */
    }
  }
}

interface Running {
  pty: Pty;
  tty: string;
  /** Bytes handed on and not taken over yet. */
  held: number;
  waiting: boolean;
  /** Hung up: its output is read to the end, since a pty that waits never says its exit; nothing above the limit is kept. */
  ending?: true;
  cut?: boolean;
  looks?: NodeJS.Timeout;
}

export class PtyPool {
  /** Every terminal until its keeper, and with it all that ran there, has ended. */
  private readonly ptys = new Map<string, Running>();
  private loaded: Promise<NodePty> | undefined;
  private readonly onEvent: (event: PtyPoolEvent) => void;
  private readonly loadPty?: () => Promise<NodePty>;
  private readonly hangUpMs: number;
  private readonly frontMs: number;

  constructor(options: {
    onEvent: (event: PtyPoolEvent) => void;
    loadPty?: () => Promise<NodePty>;
    hangUpMs?: number;
    frontMs?: number;
  }) {
    this.onEvent = options.onEvent;
    this.loadPty = options.loadPty;
    this.hangUpMs = options.hangUpMs ?? HANG_UP_MS;
    this.frontMs = options.frontMs ?? FRONT_MS;
  }

  get size(): number {
    return this.ptys.size;
  }

  has(id: string): boolean {
    return this.ptys.has(id);
  }

  private async load(): Promise<NodePty> {
    if (this.loadPty) return this.loadPty();
    // A name in a variable: the package is optional, so its types may be missing.
    const name = 'node-pty';
    const folder = dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));
    if (process.platform === 'darwin') {
      const line = allowHelper(folder);
      if (line) this.onEvent({ type: 'log', line });
    }
    const module = (await import(name)) as NodePty & { default?: NodePty };
    return module.default ?? module;
  }

  /** Hangs up everything that runs in these terminals, as closing a window does, then ends what ignored it. */
  hangUp(ids: string[], then?: () => void): void {
    const names = () => ids.flatMap((id) => this.ptys.get(id)?.tty ?? []);
    if (!names().length) {
      then?.();
      return;
    }
    for (const id of ids) {
      const entry = this.ptys.get(id);
      if (!entry) continue;
      entry.ending = true;
      if (entry.waiting) entry.pty.resume();
    }
    signalTtys(names(), 'SIGHUP');
    setTimeout(() => {
      signalTtys(names(), 'SIGKILL');
      then?.();
    }, this.hangUpMs);
  }

  hangUpAll(then?: () => void): void {
    this.hangUp([...this.ptys.keys()], then);
  }

  async open(m: {
    id: string;
    cwd: string;
    command: string[];
    env: Record<string, string>;
    cols: number;
    rows: number;
  }): Promise<void> {
    if (this.ptys.has(m.id)) {
      this.onEvent({ type: 'failed', id: m.id, error: 'A terminal with that id is already open.' });
      return;
    }
    try {
      this.loaded ??= this.load();
      const { spawn } = await this.loaded;
      // zsh would make one up, from who logged in to the Mac.
      const keeper = (m.env.LOGNAME === undefined ? 'unset LOGNAME\n' : '') + KEEPER;
      const pty = spawn(KEEPER_SHELL, ['-f', '-c', keeper, 'nerv-terminal', ...m.command], {
        name: 'xterm-256color',
        cols: m.cols,
        rows: m.rows,
        cwd: m.cwd,
        env: m.env,
        encoding: null,
      });
      const entry: Running = {
        pty,
        tty: pty.ptsName.replace('/dev/', ''),
        held: 0,
        waiting: false,
      };
      this.ptys.set(m.id, entry);
      let front = '';
      const look = () => {
        entry.looks = undefined;
        if (!this.ptys.has(m.id)) return;
        const name = pty.process;
        if (name && name !== front) this.onEvent({ type: 'front', id: m.id, name: (front = name) });
      };
      pty.onData((data) => {
        // Once something is left out nothing follows, so what is shown has no hole.
        if (entry.ending && (entry.cut ||= entry.held > HOLD)) return;
        entry.held += data.length;
        entry.looks ??= setTimeout(look, this.frontMs);
        this.onEvent({ type: 'data', id: m.id, data });
        if (entry.held > HOLD && !entry.waiting && !entry.ending) {
          entry.waiting = true;
          pty.pause();
        }
      });
      pty.onExit(({ exitCode, signal }) => {
        clearTimeout(entry.looks);
        this.ptys.delete(m.id);
        this.onEvent({ type: 'exit', id: m.id, code: signal ? 128 + signal : exitCode });
      });
      this.onEvent({ type: 'opened', id: m.id });
    } catch (e) {
      this.loaded = undefined;
      const why = e instanceof Error ? e.message.split('\n')[0]! : String(e);
      this.onEvent({ type: 'failed', id: m.id, error: `Terminals are off on this base: ${why}` });
    }
  }

  write(id: string, data: Buffer): void {
    this.ptys.get(id)?.pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.ptys.get(id)?.pty.resize(cols, rows);
  }

  close(id: string): void {
    if (this.ptys.has(id)) this.hangUp([id]);
  }

  taken(id: string, bytes: number): void {
    const entry = this.ptys.get(id);
    if (!entry) return;
    entry.held = Math.max(0, entry.held - bytes);
    if (entry.waiting && !entry.ending && entry.held < GO_ON) {
      entry.waiting = false;
      entry.pty.resume();
    }
  }
}
