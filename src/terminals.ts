/**
 * F-174-T02: terminals on the Coding page, on the owner's base only (docs/decisions/web-terminals.md). The service
 * keeps the list, the one-time tickets and the last output in memory; a separate process owns every pty
 * (src/terminal-host.ts), over a private pipe no other program can open. Nothing typed or shown is written down.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { WebSocket } from 'ws';
import { scrubAgentEnv } from './coding-agents.ts';
import { hasProgram, TERMINAL_AGENTS, type TerminalAgent } from './terminal-agents.ts';
import { dropRoots, quotePath, readDropped, searchDropped } from './terminal-drop.ts';
import { GUARDED_GIT, type Guard } from './terminal-guard.ts';
import { readWindows } from './terminal-layout.ts';
import { PasteMode } from './terminal-paste.ts';
import { AgentStatus, WORKING_MS } from './terminal-status.ts';
import type { TerminalEnd, TerminalOpening } from './terminal-ledger.ts';
import type { DropAnswer, SavedWindow, TerminalList, TerminalsOff, TerminalView } from './terminal-view.ts';

export const MAX_TERMINALS = 24;
export const TICKET_MS = 30_000;
/** What a reload sees again, in memory only. */
export const KEEP_BYTES = 256 * 1024;
/** Four pages that reload at once, one ticket per terminal each. */
const MAX_TICKETS = 4 * MAX_TERMINALS;
const MAX_VIEWERS = 8;
/** A page that reads slower than the shell writes: the shell waits above this. */
const MAX_BEHIND = 1024 * 1024;
const CHECK_SESSION_MS = 10_000;
/** How often a page hears of one agent's state and line at most. */
const SAYS_EVERY_MS = 300;
/** An agent's command is typed once the shell's prompt has stood for this long; without a prompt by the second, never. */
const QUIET_MS = 150;
const TYPE_BY_MS = 10_000;
/**
 * What the page's emulator (xterm 6.0.0) answers by itself, each in a frame of its own and in no other form: focus, its
 * kind, that it is well, the cursor's place, a mode, a colour, a setting. Anything else is the owner's.
 */
const EMULATOR_ANSWER = new RegExp(
  `^\\x1b(?:${[
    '\\[[IO]',
    '\\[\\?1;2c',
    '\\[>0;276;0c',
    '\\[0n',
    '\\[\\??\\d{1,5};\\d{1,5}R',
    '\\[\\??\\d{1,5};[0-4]\\$y',
    '\\](?:4;\\d{1,3}|1[0-2]);rgb:[0-9a-f]{4}/[0-9a-f]{4}/[0-9a-f]{4}\\x1b\\\\',
    'P(?:0\\$r|1\\$r(?:[01]"q|61;1"p|\\d{1,5};\\d{1,5}r|0m|[1-6] q))\\x1b\\\\',
  ].join('|')})$`,
);
export const MAX_FRAME = 64 * 1024;

export interface TerminalFolder {
  id: string;
  label: string;
  path: string;
  /** F-174-T29: the guard refuses writes here. */
  readOnly?: true;
  /** The primary checkout of the repository whose worktree this is. */
  repo?: string;
}
export type HostRequest =
  | {
      type: 'open';
      id: string;
      cwd: string;
      command: string[];
      env: Record<string, string>;
      cols: number;
      rows: number;
    }
  | { type: 'input'; id: string; data: Buffer }
  | { type: 'resize'; id: string; cols: number; rows: number }
  /** So many bytes of output have been taken over: the host reads the pty on. */
  | { type: 'taken'; id: string; bytes: number }
  | { type: 'close'; id: string };
export type HostEvent =
  | { type: 'opened'; id: string }
  | { type: 'failed'; id: string; error: string }
  | { type: 'data'; id: string; data: Buffer }
  | { type: 'exit'; id: string; code: number }
  /** F-174-T05: another program is in front now. */
  | { type: 'front'; id: string; name: string }
  /** The host process is gone, and every pty with it. */
  | { type: 'gone' };
export interface HostLink {
  send(message: HostRequest): void;
  stop(): Promise<void>;
}
export type StartHost = (hear: (event: HostEvent) => void) => HostLink;

interface Entry extends TerminalView {
  path: string;
  device: string;
  sortieId: string;
  open: boolean;
  /** Whether a page has shown it yet. */
  joined: boolean;
  opened: { done: () => void; fail: (e: Error) => void };
  kept: Buffer[];
  keptBytes: number;
  bytesIn: number;
  bytesOut: number;
  viewers: Set<WebSocket>;
  mains: ReadonlyMap<string, string>;
  /** The agent's command, until it is typed; `enter` when the owner ran it before. */
  toType?: { line: string; enter: boolean; shell: PasteMode; quiet?: NodeJS.Timeout; end?: NodeJS.Timeout };
  /** F-174-T05: an agent's state and line, what of them the pages know, and when it counts as quiet. */
  status?: { now: AgentStatus; told: string; quiet?: NodeJS.Timeout; hold?: NodeJS.Timeout };
  /** The command typed that waits for the owner's Enter. */
  waits?: string;
}

export class TerminalRefused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The agents' own folders, beside what a coding job gets; NERV's secrets and variables never pass. */
const AGENT_CONFIG = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
/** agy's shared server may run outside the guard; it listens on a changing port, so the profile cannot name it. */
const NO_AGY_SERVER = { AGY_ENABLE_SHARED_SERVER: '0' };
export function terminalEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out = scrubAgentEnv(env);
  for (const key of AGENT_CONFIG) if (typeof env[key] === 'string') out[key] = env[key];
  return { ...out, ...GUARDED_GIT, ...NO_AGY_SERVER, TERM: 'xterm-256color' };
}

const loginShell = (env: Record<string, string>): string =>
  env.SHELL && isAbsolute(env.SHELL) && existsSync(env.SHELL)
    ? env.SHELL
    : process.platform === 'darwin'
      ? '/bin/zsh'
      : '/bin/sh';

const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};
const inside = (path: string, folder: string): boolean => path === folder || path.startsWith(folder + sep);
const WORKTREE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Where a terminal may open: the home folder and the worktrees beside each repository (`<repo>.worktrees/<name>`, a
 * coding job's `job-<id>` among them). Then, last and marked, the primary checkouts and the install folders: the guard
 * keeps every terminal from writing there (F-174-T29), and the page never picks one by itself.
 */
export function terminalFolders(options: {
  home: string;
  repos: readonly { id: string; localPath: string }[];
  installs: readonly string[];
}): TerminalFolder[] {
  const guarded = [...options.repos.map((r) => r.localPath), ...options.installs].map((p) => real(p) ?? resolve(p));
  const allowed = (path: string) => !guarded.some((g) => inside(path, g));
  const out: TerminalFolder[] = [];
  const home = real(options.home);
  if (home && allowed(home)) out.push({ id: 'home', label: '~', path: home });
  for (const repo of options.repos) {
    const primary = real(repo.localPath);
    const trees = real(join(dirname(repo.localPath), `${basename(repo.localPath)}.worktrees`));
    if (!primary || !trees) continue;
    for (const name of readdirSync(trees).sort()) {
      const path = join(trees, name);
      if (!WORKTREE.test(name) || !allowed(path) || !isWorktreeOf(path, primary)) continue;
      out.push({ id: `${repo.id}/${name}`, label: `${repo.id} · ${name}`, path, repo: primary });
    }
  }
  const installs = [...new Set(options.installs.flatMap((p) => real(p) ?? []))];
  for (const path of installs)
    out.push({ id: `install/${basename(path)}`, label: basename(path), path, readOnly: true });
  for (const repo of options.repos) {
    const path = real(repo.localPath);
    if (path && !installs.includes(path)) out.push({ id: repo.id, label: repo.id, path, readOnly: true });
  }
  return out;
}

/** A linked worktree's `.git` is a file naming its folder in the repository; a link or a plain folder is not one. */
function isWorktreeOf(path: string, primary: string): boolean {
  try {
    if (!lstatSync(path).isDirectory() || !lstatSync(join(path, '.git')).isFile()) return false;
    const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(join(path, '.git'), 'utf8'))?.[1];
    return gitdir !== undefined && inside(resolve(path, gitdir.trim()), join(primary, '.git', 'worktrees'));
  } catch {
    return false;
  }
}

const isSize = (cols: unknown, rows: unknown): boolean =>
  Number.isInteger(cols) &&
  Number.isInteger(rows) &&
  (cols as number) >= 2 &&
  (cols as number) <= 500 &&
  (rows as number) >= 1 &&
  (rows as number) <= 300;

const digest = (value: string) => createHash('sha256').update(value).digest();

export class Terminals {
  private readonly entries = new Map<string, Entry>();
  private tickets: { hash: Buffer; id: string; session: string; expires: number }[] = [];
  private host: HostLink | undefined;
  private stopped = false;
  private readonly closing = new Set<Promise<void>>();
  private readonly mainMoved = new Set<string>();
  private readonly deps: {
    folders: () => TerminalFolder[];
    record: { open(x: TerminalOpening): Promise<string>; close(x: TerminalEnd): Promise<void> };
    /** F-174-T03: where each device last had its windows; none is kept without it. */
    layouts?: {
      read(device: string): Promise<SavedWindow[]>;
      save(device: string, windows: SavedWindow[]): Promise<void>;
    };
    startHost: StartHost;
    /** Wraps the shell's command so that nothing in it writes to a protected folder; without one every terminal is refused. */
    guard?: (command: string[]) => string[];
    /** F-174-T12: the tighter guard of Codex's window; without it Codex does not open. */
    codex?: Guard['codex'];
    /** The launch buttons' commands the owner has run once; without it every one waits for Enter. */
    commands?: { used(): Promise<string[]>; use(line: string): Promise<void> };
    /** Whether an agent's program is on this base. */
    hasProgram?: (name: string) => boolean;
    /** F-174-T29: where `main` of the primary checkouts points, and which of them moved during a terminal. */
    mains?: Pick<Guard, 'mains' | 'moved'>;
    /** Whether node-pty is there; it is an optional package. */
    installed?: () => boolean;
    clock?: () => number;
    /** How long an agent's command waits for the shell's prompt. */
    typeByMs?: number;
    env?: NodeJS.ProcessEnv;
  };

  constructor(deps: Terminals['deps']) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.clock ?? Date.now)();
  }

  /** Why no terminal opens here, or null when one does. */
  off(): TerminalsOff | null {
    if (!this.deps.guard) return 'no-guard';
    return this.deps.installed?.() === false ? 'no-package' : null;
  }

  private has(agent: TerminalAgent): boolean {
    return (this.deps.hasProgram ?? hasProgram)(agent.program);
  }

  /** Waits for the terminals that just ended, so what they moved is in it. */
  async list(): Promise<TerminalList> {
    await Promise.all(this.closing);
    return {
      off: this.off(),
      terminals: [...this.entries.values()]
        .filter((e) => e.open)
        .map(({ id, folder, label, started, agent, status }) => ({
          id,
          folder,
          label,
          started,
          ...(agent && { agent }),
          ...(status && { says: status.now.read(this.now()) }),
        })),
      folders: this.deps.folders().map(({ id, label, readOnly, repo }) => ({
        id,
        label,
        ...(readOnly && { readOnly }),
        ...(repo && { worktree: true }),
      })),
      agents: TERMINAL_AGENTS.map((a) => ({
        id: a.id,
        name: a.name,
        install: this.has(a) ? null : a.install,
        ...(a.id === 'codex' && { worktreeOnly: true }),
      })),
      mainMoved: [...this.mainMoved],
      max: MAX_TERMINALS,
    };
  }

  /** F-174-T03: `device` is a paired device's id, or `dashboard`. */
  async layout(device: string): Promise<{ windows: SavedWindow[] }> {
    return { windows: (await this.deps.layouts?.read(device)) ?? [] };
  }
  async saveLayout(device: string, input: Record<string, unknown>): Promise<void> {
    const windows = Object.keys(input).join() === 'windows' ? readWindows(input.windows) : undefined;
    if (!windows) throw new TerminalRefused(400, 'Send each window once, with its folder and its place.');
    await this.deps.layouts?.save(device, windows);
  }

  /** Opens a terminal for the signed-in owner, with an agent's command typed in if one is named; resolves once its shell runs. */
  async open(input: Record<string, unknown>, device: string): Promise<{ id: string; waits: boolean }> {
    const { folder, agent: agentId, cols = 80, rows = 24 } = input;
    if (Object.keys(input).some((k) => !['folder', 'agent', 'cols', 'rows'].includes(k)) || !isSize(cols, rows))
      throw new TerminalRefused(400, 'Send the folder, and the size in columns and rows.');
    if (this.stopped) throw new TerminalRefused(503, 'NERV is stopping.');
    const { guard } = this.deps;
    if (!guard || this.off()) throw new TerminalRefused(503, `Terminals are off on this base (${this.off()}).`);
    const place = this.deps.folders().find((f) => f.id === folder);
    if (!place) throw new TerminalRefused(400, 'No terminal opens in that folder.');
    const agent = TERMINAL_AGENTS.find((a) => a.id === agentId);
    if ('agent' in input && !agent) throw new TerminalRefused(400, 'No such agent.');
    if (agent && !this.has(agent)) throw new TerminalRefused(409, `${agent.name} is not installed: ${agent.install}`);
    const { repo } = place;
    const { codex } = this.deps;
    if (agent?.id === 'codex' && !codex) throw new TerminalRefused(503, 'Codex opens only inside its own guard.');
    if (agent?.id === 'codex' && !repo)
      throw new TerminalRefused(400, 'Codex opens only in a worktree of a listed repository.');
    if (this.entries.size >= MAX_TERMINALS)
      throw new TerminalRefused(409, `${MAX_TERMINALS} terminals are open: close one first.`);
    const env = terminalEnv(this.deps.env ?? process.env);
    let command: string[];
    try {
      const shell = [loginShell(env), '-l'];
      command = agent?.id === 'codex' ? codex!(place.path, repo!, shell) : guard(shell);
    } catch {
      throw new TerminalRefused(503, 'The guard of the protected folders could not be set up.');
    }
    const id = randomUUID();
    let opened!: Entry['opened'];
    const running = new Promise<void>((done, fail) => (opened = { done, fail }));
    running.catch(() => {});
    const entry: Entry = {
      id,
      folder: place.id,
      label: place.label,
      ...(agent && { agent: agent.id, status: { now: new AgentStatus(this.now()), told: '' } }),
      path: place.path,
      device,
      started: new Date(this.now()).toISOString(),
      sortieId: '',
      open: false,
      joined: false,
      opened,
      kept: [],
      keptBytes: 0,
      bytesIn: 0,
      bytesOut: 0,
      viewers: new Set(),
      mains: new Map(),
    };
    this.entries.set(id, entry);
    try {
      if (this.deps.mains) entry.mains = await this.deps.mains.mains();
      if (agent) {
        const used = (await this.deps.commands?.used()) ?? [];
        entry.toType = { line: agent.line, enter: used.includes(agent.line), shell: new PasteMode() };
      }
      const label = agent ? `${agent.name} · ${place.label}` : place.label;
      entry.sortieId = await this.deps.record.open({ folder: place.path, label, device });
    } catch (e) {
      this.entries.delete(id);
      throw new TerminalRefused(403, e instanceof Error ? e.message : 'The terminal was refused.');
    }
    if (this.stopped) {
      this.ended(entry, null);
      throw new TerminalRefused(503, 'NERV is stopping.');
    }
    // Told to the page: the command stands there until the owner presses Enter.
    const waits = entry.toType?.enter === false;
    this.host ??= this.deps.startHost((e) => this.heard(e));
    this.host.send({
      type: 'open',
      id,
      cwd: place.path,
      command,
      env,
      cols: cols as number,
      rows: rows as number,
    });
    await running;
    return { id, waits };
  }

  /** A one-time ticket for one terminal's socket, tied to the session that asked. */
  ticket(id: string, session: string): { ticket: string; expiresInMs: number } {
    if (!this.entries.get(id)?.open) throw new TerminalRefused(404, 'No such terminal.');
    this.dropTickets();
    if (this.tickets.length >= MAX_TICKETS) this.tickets.shift();
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.push({ hash: digest(ticket), id, session, expires: this.now() + TICKET_MS });
    return { ticket, expiresInMs: TICKET_MS };
  }

  private dropTickets(): void {
    this.tickets = this.tickets.filter((t) => t.expires > this.now());
  }

  /** Uses a ticket up: the terminal and session it was made for, or undefined. */
  take(ticket: string): { id: string; session: string } | undefined {
    this.dropTickets();
    const hash = digest(ticket);
    const found = this.tickets.find((t) => timingSafeEqual(t.hash, hash));
    if (!found) return undefined;
    this.tickets = this.tickets.filter((t) => t !== found);
    return this.entries.get(found.id)?.open ? { id: found.id, session: found.session } : undefined;
  }

  /** Joins a page to a terminal: what is kept first, then live. `valid` says whether its session still stands. */
  attach(id: string, client: WebSocket, valid: () => boolean): void {
    const entry = this.entries.get(id);
    if (!entry?.open || entry.viewers.size >= MAX_VIEWERS) {
      client.close(1013, 'Not available.');
      return;
    }
    client.on('error', () => {});
    let alive = true;
    const check = setInterval(() => {
      if (!valid()) client.close(4401, 'Signed out.');
      else if (!alive) client.terminate();
      else {
        alive = false;
        client.ping();
      }
    }, CHECK_SESSION_MS);
    check.unref();
    client.on('pong', () => {
      alive = true;
    });
    client.once('close', () => {
      clearInterval(check);
      entry.viewers.delete(client);
    });
    client.on('message', (data, binary) => {
      if (client.readyState !== WebSocket.OPEN || !entry.open) return;
      if (!valid()) {
        client.close(4401, 'Signed out.');
        return;
      }
      if (binary) {
        const bytes = Buffer.isBuffer(data) ? data : Buffer.concat([data].flat() as Buffer[]);
        entry.bytesIn += bytes.length;
        entry.status?.now.typed(bytes, this.now());
        this.says(entry);
        this.pressed(entry, bytes);
        this.host?.send({ type: 'input', id, data: bytes });
        return;
      }
      const size = readSize(String(data));
      if (size) {
        entry.status?.now.resized(this.now());
        this.host?.send({ type: 'resize', id, ...size });
      } else client.close(1003, 'Send bytes, or the size.');
    });
    // The page sends nothing before this. The first page gets it at once, since its emulator answers what a program asks
    // at its start; a later one after the kept output, whose questions nobody asks any more.
    const live = () => client.send(JSON.stringify({ live: true }));
    if (!entry.joined) live();
    if (entry.keptBytes) client.send(Buffer.concat(entry.kept));
    if (entry.joined) live();
    if (entry.status) client.send(JSON.stringify({ says: entry.status.now.read(this.now()) }));
    entry.joined = true;
    entry.viewers.add(client);
  }

  /**
   * Types the agent's command at the shell's prompt: when it asks for paste marks and is quiet. An ordinary question of
   * a start-up file asks for none, so it does not get the command as its answer. Known limit: one that does ask for them
   * (zsh's `vared`, or after a program that left mode 2004 on) still gets it, and Enter on it then counts as a run.
   */
  private typeSoon(entry: Entry, output: Buffer): void {
    const { toType } = entry;
    if (!toType) return;
    toType.shell.see(output);
    clearTimeout(toType.quiet);
    if (toType.shell.asked) toType.quiet = setTimeout(() => this.typeNow(entry), QUIET_MS);
  }

  private typeNow(entry: Entry): void {
    const toType = this.untype(entry);
    if (!toType) return;
    if (!toType.enter) entry.waits = toType.line;
    this.host?.send({ type: 'input', id: entry.id, data: Buffer.from(toType.line + (toType.enter ? '\r' : '')) });
  }

  /** The command is typed from here on, or never. */
  private untype(entry: Entry): Entry['toType'] {
    const { toType } = entry;
    entry.toType = undefined;
    clearTimeout(toType?.quiet);
    clearTimeout(toType?.end);
    return toType;
  }

  /** Tells the page that no command comes; with the command when the shell showed no prompt, for the owner to type. */
  private notTyped(entry: Entry, line?: string): void {
    for (const client of entry.viewers) client.send(JSON.stringify({ typed: false, line }));
  }

  /**
   * The owner's Enter on an unchanged command: from now on its button runs it. What they type before the command stands
   * there cancels it, so the two never join in one line, and the page hears it.
   */
  private pressed(entry: Entry, bytes: Buffer): void {
    if (!(entry.toType || entry.waits) || EMULATOR_ANSWER.test(bytes.toString('latin1'))) return;
    if (entry.toType) {
      this.untype(entry);
      this.notTyped(entry);
      return;
    }
    const line = entry.waits!;
    entry.waits = undefined;
    if (bytes.toString() !== '\r') return;
    void this.deps.commands
      ?.use(line)
      .catch((e: unknown) => console.error(`Terminal command not kept: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** F-174-T04: where a file dropped on this terminal lies, quoted for its shell. The page pastes it; nothing runs here. */
  async dropped(id: string, input: Record<string, unknown>): Promise<DropAnswer> {
    const entry = this.entries.get(id);
    if (!entry?.open) throw new TerminalRefused(404, 'No such terminal.');
    const file = readDropped(input);
    if (!file) throw new TerminalRefused(400, "Send the file's name, size and date.");
    const shell = loginShell(terminalEnv(this.deps.env ?? process.env));
    const folders = this.deps.folders();
    const own = folders.find((f) => f.id === 'home')?.path ?? entry.path;
    const { paths, partial, unread, silent, home } = await searchDropped(file, dropRoots(folders, entry), own).catch(
      () => {
        throw new TerminalRefused(503, 'NERV could not look for the file. Drop it again.');
      },
    );
    const short = (path: string) => {
      // A folder that did not answer keeps the name it was asked by.
      const base = [home, own].find((h) => inside(path, h));
      return base === undefined ? path : `~${path.slice(base.length)}`;
    };
    const found = paths.flatMap((path) => {
      const quoted = quotePath(path, shell);
      return quoted === undefined ? [] : [{ label: short(path), text: `${quoted} ` }];
    });
    return {
      found,
      partial,
      unread: unread.slice(0, 3).map(short),
      silent: silent.slice(0, 5).map(short),
      unsafe: found.length < paths.length,
    };
  }

  close(id: string): void {
    if (!this.entries.get(id)?.open) throw new TerminalRefused(404, 'No such terminal.');
    this.host?.send({ type: 'close', id });
  }

  /** Ends every terminal and waits until its end is in the ledger. */
  async stop(): Promise<void> {
    this.stopped = true;
    const host = this.host;
    await host?.stop();
    for (const entry of [...this.entries.values()]) if (entry.sortieId) this.ended(entry, null);
    await Promise.all(this.closing);
  }

  private heard(event: HostEvent): void {
    if (event.type === 'gone') {
      this.host = undefined;
      for (const entry of [...this.entries.values()]) if (entry.sortieId) this.ended(entry, null);
      return;
    }
    const entry = this.entries.get(event.id);
    if (!entry) return;
    if (event.type === 'opened') {
      entry.open = true;
      if (entry.toType)
        entry.toType.end = setTimeout(() => {
          // A prompt that never keeps still, with a clock say, gets the command now.
          if (entry.toType?.shell.asked) this.typeNow(entry);
          else this.notTyped(entry, this.untype(entry)?.line);
        }, this.deps.typeByMs ?? TYPE_BY_MS);
      entry.opened.done();
    } else if (event.type === 'failed') this.ended(entry, null, event.error);
    else if (event.type === 'exit') this.ended(entry, event.code);
    else if (event.type === 'front') {
      const shell = basename(loginShell(terminalEnv(this.deps.env ?? process.env)));
      // A login shell may call itself "-zsh".
      entry.status?.now.front(event.name.replace(/^-/, '') === shell);
      this.says(entry);
    } else this.show(entry, event.data);
  }

  /** Tells the pages when an agent's state or line changed; looks again once it may have become quiet. */
  private says(entry: Entry): void {
    const { status, viewers } = entry;
    if (!status || status.hold) return;
    const says = JSON.stringify({ says: status.now.read(this.now()) });
    if (says === status.told) return;
    for (const client of viewers) client.send(says);
    status.told = says;
    // A spinner in the title changes it ten times a second; what comes meanwhile is told at the end.
    status.hold = setTimeout(() => {
      status.hold = undefined;
      this.says(entry);
    }, SAYS_EVERY_MS);
    status.hold.unref();
  }

  private show(entry: Entry, data: Buffer): void {
    if (entry.status) {
      entry.status.now.see(data, this.now());
      this.says(entry);
      clearTimeout(entry.status.quiet);
      entry.status.quiet = setTimeout(() => this.says(entry), WORKING_MS + 50);
      entry.status.quiet.unref();
    }
    this.typeSoon(entry, data);
    entry.bytesOut += data.length;
    entry.kept.push(data);
    entry.keptBytes += data.length;
    while (entry.keptBytes > KEEP_BYTES) {
      const first = entry.kept[0]!;
      const over = entry.keptBytes - KEEP_BYTES;
      if (first.length <= over) entry.kept.shift();
      else entry.kept[0] = first.subarray(over);
      entry.keptBytes -= Math.min(first.length, over);
    }
    // The shell writes on only as fast as the slowest page reads.
    const waits: Promise<void>[] = [];
    for (const client of entry.viewers) {
      if (client.readyState !== WebSocket.OPEN) continue;
      const sent = new Promise<void>((done) => client.send(data, () => done()));
      if (client.bufferedAmount > MAX_BEHIND) waits.push(sent);
    }
    const taken = () => this.host?.send({ type: 'taken', id: entry.id, bytes: data.length });
    if (waits.length) void Promise.all(waits).then(taken);
    else taken();
  }

  /** `packed-refs` stays writable for the worktrees, so `main` is compared once the shell is gone. */
  private async moved(entry: Entry): Promise<string[]> {
    const moved = (await this.deps.mains?.moved(entry.mains)) ?? [];
    for (const repo of moved) this.mainMoved.add(repo);
    return moved;
  }

  private ended(entry: Entry, exitCode: number | null, error?: string): void {
    if (!this.entries.delete(entry.id)) return;
    entry.open = false;
    this.untype(entry);
    clearTimeout(entry.status?.quiet);
    clearTimeout(entry.status?.hold);
    entry.opened.fail(new TerminalRefused(503, error ?? 'The terminal ended.'));
    for (const client of entry.viewers) {
      client.send(JSON.stringify({ exit: exitCode }));
      client.close(1000);
    }
    const { sortieId, path, device, started, bytesIn, bytesOut } = entry;
    const ended = new Date(this.now()).toISOString();
    const end = { sortieId, folder: path, device, started, ended, exitCode, bytesIn, bytesOut };
    const saved = this.moved(entry)
      .then((mainMoved) => this.deps.record.close({ ...end, ...(mainMoved.length && { mainMoved }) }))
      .catch((e: unknown) => console.error(`Terminal end not recorded: ${e instanceof Error ? e.message : String(e)}`));
    this.closing.add(saved);
    void saved.finally(() => this.closing.delete(saved));
  }
}

function readSize(text: string): { cols: number; rows: number } | undefined {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (Object.keys(value).length !== 2 || !isSize(value.cols, value.rows)) return undefined;
    return { cols: value.cols as number, rows: value.rows as number };
  } catch {
    return undefined;
  }
}
