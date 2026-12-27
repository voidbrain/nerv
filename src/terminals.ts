/**
 * F-174-T02: terminals on the Coding page, on the owner's base only (docs/decisions/web-terminals.md). The service
 * keeps the list, the one-time tickets and the last output in memory; a separate process owns every pty
 * (src/terminal-host.ts), over a private pipe no other program can open. Nothing typed or shown is written down.
 * F-174-T72: on the owner's Mac that process is a launchd job of its own, so a terminal goes on without the service, which
 * joins it again (docs/decisions/terminal-host-job.md).
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { WebSocket } from 'ws';
import { inside } from './file-names.ts';
import { FilesRefused } from './files.ts';
import type { OwnerQuestion } from './owner-confirm.ts';
import type { SshHost } from './ssh-hosts-limits.ts';
import { RemoteFiles } from './remote-files.ts';
import { hostKeyCommand, hostKeyTrouble, lookAtHostKey, sshCommand, SshStart } from './ssh-terminal.ts';
import { hasProgram, TERMINAL_AGENTS, type TerminalAgent } from './terminal-agents.ts';
import { agentCommand, continues, conversationOf, isConversation, lookForGone } from './terminal-conversation.ts';
import { dropRoots, quotePath, readDropped, readRemotePath, searchDropped } from './terminal-drop.ts';
import { loginShell, terminalEnv } from './terminal-env.ts';
import type { Guard } from './terminal-guard.ts';
import { listed } from './terminal-listed.ts';
import { encodeNote, parseNote, readWindows, type OpenTerminalRecord } from './terminal-layout.ts';
import { isOwnerTyping, PasteMode } from './terminal-paste.ts';
import { TerminalRefused } from './terminal-refused.ts';
import { AgentStatus, WORKING_MS } from './terminal-status.ts';
import { asksUnguarded, mayShow, newKey, onlyHere, OwnerAtMac, type AskingPage } from './terminal-unguarded.ts';
import type { WorkingAgent } from './terminal-working.ts';
import type { TerminalEnd, TerminalOpening } from './terminal-ledger.ts';
import type {
  DropAnswer,
  HostKeyTrouble,
  SavedWindow,
  TerminalList,
  TerminalsOff,
  TerminalView,
} from './terminal-view.ts';

export { terminalEnv, TerminalRefused };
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
/** A failing `ssh` says why and ends at once; what stands for this long came from the other side. */
const ANSWERED_MS = 300;
/** F-174-T51: a program says at its start that a conversation is gone; in more output than this it is not looked for. */
const MAX_SEEK = 64 * 1024;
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
      /** F-174-T72: opaque metadata kept by a persistent host for rebuild at join (<= 16 KB). */
      note?: string;
    }
  | { type: 'input'; id: string; data: Buffer }
  | { type: 'resize'; id: string; cols: number; rows: number }
  /** So many bytes of output have been taken over: the host reads the pty on. */
  | { type: 'taken'; id: string; bytes: number }
  | { type: 'close'; id: string }
  /** F-174-T72: confirms an exited terminal's end is in the ledger. */
  | { type: 'takeExit'; id: string }
  /** F-174-T72: hangs up every running terminal on the host. */
  | { type: 'endAll' };
export interface JoinedTerminal {
  id: string;
  note: string;
  cols: number;
  rows: number;
  front: string;
  bytesIn: number;
  bytesOut: number;
  /** When it last wrote. */
  wroteAt?: number;
  open: boolean;
  exitCode?: number;
}
export type HostEvent =
  | { type: 'opened'; id: string }
  | { type: 'failed'; id: string; error: string }
  | { type: 'data'; id: string; data: Buffer }
  /** F-174-T72: kept output already taken over before, replayed at join. */
  | { type: 'kept'; id: string; data: Buffer }
  | { type: 'exit'; id: string; code: number; bytesIn?: number; bytesOut?: number }
  /** F-174-T05: another program is in front now. */
  | { type: 'front'; id: string; name: string }
  /** F-174-T72: joined a persistent host and received its terminals. */
  | {
      type: 'joined';
      instance: string;
      terminals: JoinedTerminal[];
      protocol?: number;
      protocolMismatch?: true;
    }
  /** F-174-T72: everything kept has been sent; what follows is live. */
  | { type: 'ready'; instance: string }
  /** F-174-T72: socket dropped while the host may still live. */
  | { type: 'disconnected' }
  /** B-618: too much was typed while joining again, so held input for these terminals was dropped whole. */
  | { type: 'inputLost'; ids: string[] }
  /** F-174-T72: a newer service replaced this one on the host; write no ends. */
  | { type: 'replaced' }
  /** F-174-T72: an idle host said goodbye and will take no more requests. */
  | { type: 'idle-goodbye' }
  /** The host process is gone, and every pty with it. */
  | { type: 'gone' };
export interface HostLink {
  send(message: HostRequest): void;
  stop(): Promise<void>;
  /** F-174-T72: disconnects without ending any terminal (persistent host only). */
  leave?(): Promise<void>;
  /** F-174-T72: tries to join an already-running host at startup without starting one. */
  joinExisting?(timeoutMs?: number): Promise<boolean>;
}
export type StartHost = (hear: (event: HostEvent) => void) => HostLink;

interface Entry extends TerminalView {
  path: string;
  device: string;
  sortieId: string;
  /** F-174-T73: without the guard: what a page shows after the owner's yes at the Mac. Never kept, never listed. */
  key?: string;
  open: boolean;
  /** Whether a page has shown it yet. */
  joined: boolean;
  opened: { done: () => void; fail: (e: Error) => void };
  kept: Buffer[];
  keptBytes: number;
  bytesIn: number;
  bytesOut: number;
  viewers: Set<WebSocket>;
  /** F-174-T44: the one view whose keys and size count; none once it went away, until another asks. */
  typist?: WebSocket;
  size: { cols: number; rows: number };
  mains: ReadonlyMap<string, string>;
  /** F-174-T72: bytes the host sends again at a join that this service has already shown. */
  again?: number;
  /** F-174-T72: its last output is here already, so the host's copy is not needed. */
  keeps?: true;
  wroteAt?: number;
  /** F-174-T72: held only until opened/failed so an opening crossing with idle goodbye can retry. */
  pendingOpen?: {
    cwd: string;
    command: string[];
    env: Record<string, string>;
    cols: number;
    rows: number;
    note: string;
  };
  /** The agent's command, until it is typed; `enter` when the owner ran its button before, which is kept as `button`. */
  toType?: {
    line: string;
    button: string;
    enter: boolean;
    shell: PasteMode;
    quiet?: NodeJS.Timeout;
    end?: NodeJS.Timeout;
  };
  /** F-174-T05: an agent's state and line, what of them the pages know, and when it counts as quiet. */
  status?: { now: AgentStatus; told: string; quiet?: NodeJS.Timeout; hold?: NodeJS.Timeout };
  /** The button whose command is typed and waits for the owner's Enter. */
  waits?: string;
  /** F-174-T51: looks for the words of a program that does not find its conversation, in the first `left` bytes. */
  seeks?: { look: (data: Buffer) => boolean; left: number };
  /** F-174-T25: until the other side answers: what `ssh` said, and how to look at a key it refused. */
  ssh?: {
    start: SshStart;
    alias: string;
    env: Record<string, string>;
    answered?: NodeJS.Timeout;
    look?: AbortController;
  };
}

const OTHER_HOST =
  'Terminals from before the update still run in the older terminal host. Close them; a minute later new ones open.';

const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};
/** The longest folder path and label that the records of a terminal take (src/rpc-schemas.ts). */
const MAX_FOLDER = 1000;
const MAX_LABEL = 200;
/** A label by its two ends when it is too long. */
const shortLabel = (label: string): string =>
  label.length <= MAX_LABEL ? label : `${label.slice(0, MAX_LABEL / 2 - 1)}…${label.slice(-MAX_LABEL / 2)}`;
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

/** F-174-T44: a view asks to be the one that types ("Type here"). */
const TAKE = JSON.stringify({ take: true });
/** F-174-T25: the other side of an SSH terminal answered. */
const CONNECTED = JSON.stringify({ connected: true });
/** What a view that only watches hears: the size to show. */
const watch = ({ size }: Entry): string => JSON.stringify({ watch: size });

const digest = (value: string) => createHash('sha256').update(value).digest();

export class Terminals {
  private readonly entries = new Map<string, Entry>();
  private tickets: { hash: Buffer; id: string; session: string; expires: number }[] = [];
  private host: HostLink | undefined;
  private hostInstance: string | undefined;
  private rejoining = false;
  private protocolMismatch = false;
  private stopped = false;
  /** F-174-T72: counts the joins: bytes are confirmed only on the connection they came over. */
  private joins = 0;
  private joining: Promise<void> | undefined;
  /** Ends on their way to the ledger, and those that are there but which the host may hand over once more. */
  private readonly ending = new Set<string>();
  private readonly written = new Set<string>();
  private readonly closing = new Set<Promise<void>>();
  private readonly mainMoved = new Set<string>();
  private readonly hostKeys = new Map<string, HostKeyTrouble>();
  private readonly knownOpen = new Map<string, OpenTerminalRecord>();
  private readonly reportedUnknown = new Set<string>();
  private readonly deps: {
    folders: () => TerminalFolder[];
    /** F-174-T92: the worktrees whose work is over, which stand last in the page's lists. */
    finished?: () => ReadonlySet<string>;
    record: {
      open(x: TerminalOpening): Promise<string>;
      close(x: TerminalEnd): Promise<void>;
      unknown?(x: { id: string; seenAt: string }): Promise<void>;
    };
    /** F-174-T72: open terminal ids kept in SQLite before opening so crashes leave none unknown or unclosed. */
    open?: {
      list(): Promise<OpenTerminalRecord[]>;
      save(entry: OpenTerminalRecord): Promise<void>;
      forget(id: string): Promise<void>;
    };
    /** F-174-T03: where each device last had its windows; none is kept without it. */
    layouts?: {
      read(device: string): Promise<SavedWindow[]>;
      save(device: string, windows: SavedWindow[]): Promise<void>;
    };
    startHost: StartHost;
    /** F-174-T72: the host is a job of its own, which may hold terminals from before this service. */
    lasting?: boolean;
    /** Wraps the shell's command so that nothing in it writes to a protected folder; without one every terminal is refused. */
    guard?: (command: string[]) => string[];
    /** F-174-T12: the tighter guard of Codex's window; without it Codex does not open. */
    codex?: Guard['codex'];
    /** The launch buttons' commands the owner has run once; without it every one waits for Enter. */
    commands?: { used(): Promise<string[]>; use(line: string): Promise<void> };
    /** F-174-T25: the saved SSH hosts (label and alias); without it no remote terminal opens. */
    sshHosts?: () => readonly SshHost[];
    /** F-174-T73: the yes of the person at this Mac (src/owner-confirm.ts); without it none opens without the guard. */
    confirm?: (question: OwnerQuestion) => Promise<boolean>;
    /** F-174-T66: the real path of what the Files window may show (src/files.ts); without it nothing is taken. */
    find?: (asked: { place: unknown; path: unknown }, what: 'folder' | 'file') => Promise<string>;
    /** F-174-T89: one line on the coding job whose folder this is, shown above the shell's first output. */
    about?: (folder: string) => Promise<string | undefined>;
    /** Whether an agent's program is on this base. */
    hasProgram?: (name: string) => boolean;
    /** F-174-T29: where `main` of the primary checkouts points, and which of them moved during a terminal. */
    mains?: Pick<Guard, 'mains' | 'moved'>;
    /** Whether node-pty is there; it is an optional package. */
    installed?: () => boolean;
    clock?: () => number;
    /** How long an agent's command waits for the shell's prompt. */
    typeByMs?: number;
    /** How long `end()` waits until every terminal of a lasting host has ended. */
    endWaitMs?: number;
    env?: NodeJS.ProcessEnv;
  };

  /** F-174-T26: the folders and files of the saved hosts, behind the same guard and sign-in as a terminal there. */
  readonly remote: RemoteFiles;
  /** F-174-T73: asks the person at this Mac. */
  private readonly owner: OwnerAtMac;

  constructor(deps: Terminals['deps']) {
    this.deps = deps;
    this.owner = new OwnerAtMac(deps.confirm, () => this.now());
    const env = deps.env ?? process.env;
    this.remote = new RemoteFiles({
      hosts: () => deps.sshHosts?.() ?? [],
      guard: (command) => {
        if (!deps.guard) throw new TerminalRefused(503, 'Terminals are off on this base.');
        return deps.guard(command);
      },
      env: { ...terminalEnv(env), ...(env.SSH_AUTH_SOCK && { SSH_AUTH_SOCK: env.SSH_AUTH_SOCK }) },
    });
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

  /**
   * F-174-T72: at the service's start: joins a host that runs, for `timeoutMs` at most, and writes the ends of the
   * terminals that were lost with a host or the Mac. Every answer to a page waits for it (`ready`).
   */
  join(timeoutMs = 3_000): Promise<void> {
    return (this.joining ??= (async () => {
      for (const entry of (await this.deps.open?.list()) ?? []) this.knownOpen.set(entry.id, entry);
      if (this.stopped) return;
      if (this.deps.lasting) {
        this.host ??= this.deps.startHost((e) => this.heard(e));
        const joined = await this.host.joinExisting?.(timeoutMs);
        if (!joined && !this.rejoining) this.reconcileLost(new Set());
      } else this.reconcileLost(new Set());
      await Promise.all(this.closing);
    })().catch((e: unknown) => {
      // The next page that asks tries again: without the ids every terminal would look like one of somebody else.
      this.joining = undefined;
      throw e;
    }));
  }
  async ready(): Promise<void> {
    if (this.deps.lasting) await this.join();
  }

  /** Waits for the terminals that just ended, so what they moved is in it. `here`: for a page on this Mac (F-174-T73). */
  async list(here = false): Promise<TerminalList> {
    await Promise.all(this.closing);
    const folders = this.deps.folders();
    const done = this.deps.finished?.();
    return {
      off: this.off(),
      terminals: [...this.entries.values()].filter((e) => e.open).map((entry) => listed(entry, here, this.now())),
      folders: folders.map(({ id, label, readOnly, repo }) => ({
        id,
        label,
        ...(readOnly && { readOnly }),
        ...(repo && { worktree: true }),
        ...(done?.has(id) && { done: true }),
      })),
      agents: TERMINAL_AGENTS.map((a) => ({
        id: a.id,
        name: a.name,
        install: this.has(a) ? null : a.install,
        ...(a.id === 'codex' && { worktreeOnly: true }),
        ...(continues(a.id) && { continues: continues(a.id) }),
      })),
      hosts: (this.deps.sshHosts?.() ?? []).map((h) => h.label),
      ...(this.hostKeys.size && { hostKeys: [...this.hostKeys.values()] }),
      mainMoved: [...this.mainMoved],
      ...(here && !this.off() && this.deps.confirm && { mayUnguard: true as const }),
      max: MAX_TERMINALS,
      ...(this.rejoining && { rejoining: true as const }),
      ...(this.protocolMismatch && { protocolMismatch: true as const }),
    };
  }

  /**
   * F-174-T51: the terminals whose agent works or may work: quiet does not say which, and of one NERV did not open (an
   * empty name) nothing is known.
   */
  async working(): Promise<WorkingAgent[]> {
    await this.ready();
    await Promise.all(this.closing);
    const held = [...this.entries.values()].flatMap(({ id, open, agent, label, status, unknown }) => {
      if (open && unknown) return [{ id, name: '' }];
      const name = TERMINAL_AGENTS.find((a) => a.id === agent)?.name;
      const state = status?.now.read(this.now()).state;
      return open && name && state !== 'waiting' && state !== 'ended' ? [{ id, name: `${name} · ${label}` }] : [];
    });
    // Not joined again yet: what the database has as open may work.
    const away = this.rejoining
      ? [...this.knownOpen.values()].filter(
          (x) => !x.ended && !this.entries.has(x.id) && TERMINAL_AGENTS.some((a) => x.label.startsWith(`${a.name} · `)),
        )
      : [];
    return [...held, ...away.map((x) => ({ id: x.id, name: x.label }))];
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

  /**
   * Opens a terminal for the signed-in owner, with an agent's command typed in if one is named; resolves once its shell
   * runs. F-174-T51: with `conversation` the agent continues that one. F-174-T73: `unguarded` opens a plain one without
   * the guard (src/terminal-unguarded.ts); its `key` lets the page that asked show it.
   */
  async open(
    input: Record<string, unknown>,
    device: string,
    page?: AskingPage,
  ): Promise<{ id: string; waits: boolean; conversation?: string; key?: string }> {
    const { agent: agentId, cols = 80, rows = 24, host: hostLabel } = input;
    const unguarded = asksUnguarded(input, !!page);
    // F-174-T25: a saved SSH host takes the place of the folder and the agent; its ssh runs from the home folder.
    const remote = 'host' in input;
    // F-174-T66: a folder inside a listed one, from the Files window. No agent opens there.
    const takes = unguarded
      ? ['folder', 'unguarded', 'question']
      : remote
        ? ['host']
        : 'within' in input
          ? ['folder', 'within']
          : ['folder', 'agent', 'conversation'];
    if (Object.keys(input).some((k) => ![...takes, 'cols', 'rows'].includes(k)) || !isSize(cols, rows))
      throw new TerminalRefused(400, 'Send the folder, and the size in columns and rows.');
    const saved = remote ? this.deps.sshHosts?.().find((h) => h.label === hostLabel) : undefined;
    if (remote && !saved) throw new TerminalRefused(400, 'No saved host has that label.');
    const folder = remote ? 'home' : input.folder;
    if (this.stopped) throw new TerminalRefused(503, 'NERV is stopping.');
    if (this.rejoining) throw new TerminalRefused(503, 'NERV is joining its terminals again. Try again in a moment.');
    if (this.protocolMismatch) throw new TerminalRefused(503, OTHER_HOST);
    const { guard } = this.deps;
    if (!guard || this.off()) throw new TerminalRefused(503, `Terminals are off on this base (${this.off()}).`);
    const place: (TerminalFolder & { within?: string }) | undefined =
      'within' in input
        ? await this.placeWithin(folder, input.within)
        : this.deps.folders().find((f) => f.id === folder);
    if (!place) throw new TerminalRefused(400, 'No terminal opens in that folder.');
    const agent = TERMINAL_AGENTS.find((a) => a.id === agentId);
    if ('agent' in input && !agent) throw new TerminalRefused(400, 'No such agent.');
    const again = 'conversation' in input;
    if (again && !(agent && isConversation(agent.id, input.conversation)))
      throw new TerminalRefused(400, 'That is no conversation this agent can continue.');
    const conversation = again ? (input.conversation as string) : agent && conversationOf(agent.id);
    const look = again && agent ? lookForGone(agent.id, input.conversation as string) : undefined;
    if (again && [...this.entries.values()].some((e) => e.conversation === conversation))
      throw new TerminalRefused(409, 'This conversation is open in another terminal.');
    if (agent && !this.has(agent)) throw new TerminalRefused(409, `${agent.name} is not installed: ${agent.install}`);
    const { repo } = place;
    const { codex } = this.deps;
    if (agent?.id === 'codex' && !codex) throw new TerminalRefused(503, 'Codex opens only inside its own guard.');
    if (agent?.id === 'codex' && !repo)
      throw new TerminalRefused(400, 'Codex opens only in a worktree of a listed repository.');
    if (this.entries.size >= MAX_TERMINALS)
      throw new TerminalRefused(409, `${MAX_TERMINALS} terminals are open: close one first.`);
    if (unguarded) {
      await this.owner.ask(input.question, 'open', place.id, place.label, page!);
      if (this.stopped) throw new TerminalRefused(503, 'NERV is stopping.');
    }
    const env = terminalEnv(this.deps.env ?? process.env, unguarded);
    let command: string[];
    try {
      if (saved) {
        // The agent's socket reaches this process only; ssh itself holds the keys and judges the host key.
        const socket = (this.deps.env ?? process.env).SSH_AUTH_SOCK;
        if (socket) env.SSH_AUTH_SOCK = socket;
        command = guard(sshCommand(saved.alias));
      } else {
        const shell = [loginShell(env), '-l'];
        command = agent?.id === 'codex' ? codex!(place.path, repo!, shell) : unguarded ? shell : guard(shell);
      }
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
      ...('within' in place && { within: place.within }),
      label: saved?.label ?? place.label,
      ...(saved && { host: saved.label, ssh: { start: new SshStart(), alias: saved.alias, env } }),
      ...(agent && { agent: agent.id, status: { now: new AgentStatus(this.now()), told: '' } }),
      ...(unguarded && { unguarded, key: newKey() }),
      ...(conversation && { conversation }),
      ...(look && { seeks: { look, left: MAX_SEEK } }),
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
      size: { cols: cols as number, rows: rows as number },
      mains: new Map(),
    };
    const label = agent ? `${agent.name} · ${place.label}` : (saved?.label ?? place.label);
    this.entries.set(id, entry);
    try {
      // Without the guard `main` may move: a pull in a primary checkout is what it is for.
      if (this.deps.mains && !unguarded) entry.mains = await this.deps.mains.mains();
      if (agent) {
        const used = (await this.deps.commands?.used()) ?? [];
        entry.toType = {
          line: agentCommand(agent, conversation, again),
          button: agent.line,
          enter: used.includes(agent.line),
          shell: new PasteMode(),
        };
      }
      // Part of what is shown, never sent to the shell; without an answer the terminal opens as ever.
      const about =
        agent || saved || 'within' in place ? undefined : await this.deps.about?.(place.id).catch(() => undefined);
      if (about) this.appendKept(entry, Buffer.from(`${about}\r\n`));
      entry.sortieId = await this.deps.record.open({
        folder: place.path,
        label,
        device,
        ...(unguarded && { unguarded }),
      });
    } catch (e) {
      this.entries.delete(id);
      throw new TerminalRefused(403, e instanceof Error ? e.message : 'The terminal was refused.');
    }
    // Save the id before sending open so a crash between the two leaves none unknown.
    const mainsRecord = Object.fromEntries(entry.mains);
    const openRecord: OpenTerminalRecord = {
      id,
      sortieId: entry.sortieId,
      folder: place.path,
      device,
      started: entry.started,
      mains: mainsRecord,
      label,
      ...(unguarded && { unguarded }),
    };
    if (this.deps.open) {
      try {
        await this.deps.open.save(openRecord);
        this.knownOpen.set(id, openRecord);
      } catch (e) {
        this.ended(entry, null);
        throw new TerminalRefused(503, e instanceof Error ? e.message : 'Could not save the terminal.');
      }
    }
    if (this.stopped) {
      this.ended(entry, null);
      throw new TerminalRefused(503, 'NERV is stopping.');
    }
    // Told to the page: the command stands there until the owner presses Enter.
    const waits = entry.toType?.enter === false;
    const note = encodeNote({
      folder: place.id,
      ...('within' in place && { within: place.within }),
      label: saved?.label ?? place.label,
      path: place.path,
      ...(agent && { agent: agent.id }),
      ...(conversation && { conversation }),
      ...(saved && { host: saved.label }),
      device,
      started: entry.started,
      sortieId: entry.sortieId,
      mains: mainsRecord,
    });
    entry.pendingOpen = { cwd: place.path, command, env, cols: cols as number, rows: rows as number, note };
    this.host ??= this.deps.startHost((e) => this.heard(e));
    this.host.send({ type: 'open', id, ...entry.pendingOpen });
    await running;
    return { id, waits, ...(conversation && { conversation }), ...(entry.key && { key: entry.key }) };
  }

  /** F-174-T73: the digits this page shows while the Mac asks about opening a `folder`, or showing a `terminal`. */
  question(input: Record<string, unknown>, page?: AskingPage): { question: string; code: string } {
    onlyHere(page);
    const { folder, terminal } = input;
    const opens = 'folder' in input;
    const found = opens
      ? this.deps.folders().find((f) => f.id === folder)
      : [...this.entries.values()].find((e) => e.id === terminal && e.open && e.unguarded);
    if (Object.keys(input).length !== 1 || !found) throw new TerminalRefused(400, 'Send a folder or a terminal.');
    return this.owner.question(opens ? 'open' : 'show', found.id, page);
  }

  /** F-174-T73: the key for a page that did not open this terminal without the guard itself, or before a restart. */
  async confirm(id: string, input: Record<string, unknown>, page?: AskingPage): Promise<{ key: string }> {
    onlyHere(page);
    const entry = this.entries.get(id);
    if (!entry?.open || !entry.unguarded) throw new TerminalRefused(404, 'No such terminal.');
    await this.owner.ask(input.question, 'show', id, entry.label, page);
    return { key: (entry.key ??= newKey()) };
  }

  /** The real path of what the page names in the Files window. What that may not show is opened and pasted nowhere. */
  private async find(place: unknown, path: unknown, what: 'folder' | 'file'): Promise<string> {
    if (!this.deps.find) throw new TerminalRefused(404, 'This base shows no files.');
    try {
      return await this.deps.find({ place, path }, what);
    } catch (e) {
      if (!(e instanceof FilesRefused)) throw e;
      // The page reads a 403 as "sign in".
      throw new TerminalRefused(e.status === 403 ? 400 : e.status, e.message);
    }
  }

  /**
   * F-174-T66: the folder at `within` from a listed one. It counts as part of the innermost listed folder its real path
   * is in, so one reached through home inside a primary checkout is marked read-only too.
   */
  private async placeWithin(
    folder: unknown,
    within: unknown,
  ): Promise<(TerminalFolder & { within?: string }) | undefined> {
    const path = await this.find(folder === 'home' ? 'home' : `project:${String(folder)}`, within, 'folder');
    if (path.length > MAX_FOLDER)
      throw new TerminalRefused(
        400,
        `This folder's path is longer than ${MAX_FOLDER} characters: no terminal opens there.`,
      );
    const [around] = this.deps
      .folders()
      .filter((f) => inside(path, f.path))
      .sort((a, b) => b.path.length - a.path.length);
    if (!around) return undefined;
    const rest = path.slice(around.path.length + 1);
    return { ...around, path, ...(rest && { within: rest, label: shortLabel(`${around.label}/${rest}`) }) };
  }

  /** A one-time ticket for one terminal's socket, tied to the session that asked; one without the guard takes its key. */
  ticket(id: string, session: string, here = false, key?: unknown): { ticket: string; expiresInMs: number } {
    const entry = this.entries.get(id);
    // At a start whose host has not answered yet, a terminal the database has as open is not gone.
    if (!entry && this.rejoining && this.knownOpen.has(id) && !this.knownOpen.get(id)!.ended)
      throw new TerminalRefused(503, 'NERV is joining its terminals again. Try again in a moment.');
    if (!entry?.open) throw new TerminalRefused(404, 'No such terminal.');
    if (entry.unknown || entry.otherProtocol)
      throw new TerminalRefused(
        403,
        entry.unknown
          ? 'NERV did not open this terminal, so it is not shown. You can close it.'
          : 'This terminal is from before the update and cannot be shown. You can close it.',
      );
    if (entry.unguarded) mayShow(here, entry.key, key);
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
  take(ticket: string, here = false): { id: string; session: string } | undefined {
    this.dropTickets();
    const hash = digest(ticket);
    const found = this.tickets.find((t) => timingSafeEqual(t.hash, hash));
    if (!found) return undefined;
    this.tickets = this.tickets.filter((t) => t !== found);
    const entry = this.entries.get(found.id);
    return entry?.open && (here || !entry.unguarded) ? { id: found.id, session: found.session } : undefined;
  }

  /** Joins a page to a terminal: what is kept first, then live. `valid` says whether its session still stands. */
  attach(id: string, client: WebSocket, valid: () => boolean): void {
    const entry = this.entries.get(id);
    if (!entry?.open || entry.unknown || entry.otherProtocol || entry.viewers.size >= MAX_VIEWERS) {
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
      if (entry.typist === client) entry.typist = undefined;
    });
    client.on('message', (data, binary) => {
      if (client.readyState !== WebSocket.OPEN || !entry.open) return;
      if (!valid()) {
        client.close(4401, 'Signed out.');
        return;
      }
      if (binary) {
        // Dropped, not an error: a key may cross with another view that takes over.
        if (entry.typist !== client) return;
        const bytes = Buffer.isBuffer(data) ? data : Buffer.concat([data].flat() as Buffer[]);
        entry.bytesIn += bytes.length;
        entry.status?.now.typed(bytes, this.now());
        this.says(entry);
        this.pressed(entry, bytes);
        this.host?.send({ type: 'input', id, data: bytes });
        return;
      }
      const text = String(data);
      if (text === TAKE) {
        const { typist } = entry;
        entry.typist = client;
        if (typist && typist !== client) typist.send(watch(entry));
        client.send(JSON.stringify({ typing: true }));
        return;
      }
      const size = readSize(text);
      if (!size) client.close(1003, 'Send bytes, or the size.');
      else if (entry.typist === client) {
        entry.size = size;
        entry.status?.now.resized(this.now());
        this.host?.send({ type: 'resize', id, ...size });
        for (const viewer of entry.viewers) if (viewer !== client) viewer.send(watch(entry));
      }
    });
    // The only view types; one that joins others watches, so a phone that looks changes nothing. First of all, so its
    // emulator has the size before the kept output.
    if (entry.viewers.size) client.send(watch(entry));
    else entry.typist = client;
    // The page sends nothing before this. The first page gets it at once, since its emulator answers what a program asks
    // at its start; a later one after the kept output, whose questions nobody asks any more.
    const live = () => client.send(JSON.stringify({ live: true }));
    if (!entry.joined) live();
    if (entry.keptBytes) client.send(Buffer.concat(entry.kept));
    if (entry.joined) live();
    if (this.rejoining) client.send(JSON.stringify({ rejoining: true }));
    if (entry.status) client.send(JSON.stringify({ says: entry.status.now.read(this.now()) }));
    // It may have answered after the page read the list.
    if (entry.host && !entry.ssh) client.send(CONNECTED);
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
    if (!toType.enter) entry.waits = toType.button;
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
    if (!(entry.toType || entry.waits) || !isOwnerTyping(bytes.toString('latin1'))) return;
    if (entry.toType) {
      this.untype(entry);
      this.notTyped(entry);
      return;
    }
    const button = entry.waits!;
    entry.waits = undefined;
    if (bytes.toString() !== '\r') return;
    void this.deps.commands
      ?.use(button)
      .catch((e: unknown) => console.error(`Terminal command not kept: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** F-174-T04: where a file dropped on this terminal lies, quoted for its shell. The page pastes it; nothing runs here. */
  async dropped(id: string, input: Record<string, unknown>, here = false): Promise<DropAnswer> {
    const entry = this.entries.get(id);
    if (!entry?.open || entry.unknown || entry.otherProtocol) throw new TerminalRefused(404, 'No such terminal.');
    if (entry.unguarded) onlyHere(here);
    // F-174-T85: a file of the Files window, whose place the page knows.
    const ofTree = Object.keys(input).sort().join() === 'path,place';
    const there = ofTree ? await this.find(input.place, input.path, 'file') : readRemotePath(input);
    if (there !== undefined) {
      const quoted = quotePath(there, loginShell(terminalEnv(this.deps.env ?? process.env)));
      const found = quoted === undefined ? [] : [{ label: there, text: `${quoted} ` }];
      return { found, partial: false, unread: [], silent: [], unsafe: !found.length };
    }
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
    const entry = this.entries.get(id);
    if (!entry?.open) throw new TerminalRefused(404, 'No such terminal.');
    // Its `ssh` has ended already: only the look at the key keeps it.
    if (entry.ssh?.look) entry.ssh.look.abort();
    else this.host?.send({ type: 'close', id });
  }

  /** The service stops: on a lasting host every terminal goes on; on the pipe they end with it. */
  async leave(): Promise<void> {
    this.stopped = true;
    const { host } = this;
    if (!host?.leave) return this.stop();
    for (const entry of this.entries.values()) this.letGo(entry, 'NERV is restarting.');
    await Promise.all(this.closing);
    this.host = undefined;
    await host.leave();
  }

  /** What this service holds of a terminal that goes on without it. */
  private letGo(entry: Entry, why: string): void {
    this.untype(entry);
    clearTimeout(entry.status?.quiet);
    clearTimeout(entry.status?.hold);
    clearTimeout(entry.ssh?.answered);
    entry.ssh?.look?.abort();
    entry.opened.fail(new TerminalRefused(503, why));
    for (const client of entry.viewers) client.close(1001, why);
  }

  /**
   * F-174-T72: the owner stops NERV for good: no terminal opens any more, every one is ended, and it resolves once each
   * end is in the ledger. It throws when that is not seen, and then writes no end: whoever asked ends the host itself.
   */
  async end(): Promise<void> {
    this.stopped = true;
    await this.ready();
    const { host } = this;
    if (!host?.leave) return this.stop();
    host.send({ type: 'endAll' });
    const until = Date.now() + (this.deps.endWaitMs ?? 5_000);
    while ((this.entries.size || this.rejoining) && Date.now() < until)
      await new Promise((done) => setTimeout(done, 20));
    await Promise.all(this.closing);
    if (this.entries.size || this.rejoining) throw new Error('Not every terminal ended.');
  }

  /** Ends the host on the pipe and with it every terminal, and waits until each end is in the ledger. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.host?.stop();
    for (const entry of [...this.entries.values()]) if (entry.sortieId) this.ended(entry, null);
    await Promise.all(this.closing);
  }

  private heard(event: HostEvent): void {
    if (event.type === 'disconnected') {
      this.rejoining = true;
      for (const entry of this.entries.values())
        for (const client of entry.viewers) client.send(JSON.stringify({ rejoining: true }));
      return;
    }
    if (event.type === 'inputLost') {
      const note = JSON.stringify({ inputLost: true });
      for (const id of event.ids) {
        const entry = this.entries.get(id);
        if (!entry?.open) continue;
        for (const client of entry.viewers) if (client.readyState === WebSocket.OPEN) client.send(note);
      }
      return;
    }
    if (event.type === 'replaced') {
      // It opens none either: a new connection would take the host back from the newer service.
      this.stopped = true;
      this.host = undefined;
      this.rejoining = false;
      for (const entry of this.entries.values()) this.letGo(entry, 'A newer NERV has the terminals.');
      this.entries.clear();
      return;
    }
    if (event.type === 'idle-goodbye') {
      this.hostInstance = undefined;
      this.protocolMismatch = false;
      for (const entry of this.entries.values())
        if (entry.pendingOpen) this.host?.send({ type: 'open', id: entry.id, ...entry.pendingOpen });
      return;
    }
    if (event.type === 'joined') {
      this.handleJoined(event);
      return;
    }
    if (event.type === 'ready') return;
    if (event.type === 'gone') {
      this.host = undefined;
      this.hostInstance = undefined;
      this.rejoining = false;
      this.protocolMismatch = false;
      for (const entry of [...this.entries.values()]) this.lost(entry);
      this.reconcileLost(new Set());
      return;
    }
    const entry = this.entries.get(event.id);
    if (!entry) return;
    if (event.type === 'opened') {
      entry.pendingOpen = undefined;
      entry.open = true;
      if (entry.toType)
        entry.toType.end = setTimeout(() => {
          // A prompt that never keeps still, with a clock say, gets the command now.
          if (entry.toType?.shell.asked) this.typeNow(entry);
          else this.notTyped(entry, this.untype(entry)?.line);
        }, this.deps.typeByMs ?? TYPE_BY_MS);
      entry.opened.done();
    } else if (event.type === 'failed') {
      entry.pendingOpen = undefined;
      this.ended(entry, null, event.error);
    } else if (event.type === 'exit') {
      // The base sends no output, so of another host's terminal only the host knows the counts.
      if (entry.otherProtocol) Object.assign(entry, { bytesIn: event.bytesIn ?? 0, bytesOut: event.bytesOut ?? 0 });
      const { ssh } = entry;
      const state = ssh && !ssh.look && hostKeyTrouble(ssh.start.text);
      if (state) void this.keyRefused(entry, state).finally(() => this.ended(entry, event.code, undefined, true));
      else if (!ssh?.look) this.ended(entry, event.code, undefined, true);
    } else if (event.type === 'kept') {
      // Only an entry made at this join lacks it.
      if (entry.unknown || entry.keeps) return;
      this.appendKept(entry, event.data);
      entry.status?.now.see(event.data, entry.wroteAt ?? this.now());
    } else if (event.type === 'front') {
      if (entry.unknown) return;
      entry.status?.now.front(this.isShell(event.name));
      this.says(entry);
    } else if (entry.unknown) {
      // Never shown, but taken over: else its program would wait for ever once enough is unread.
      this.host?.send({ type: 'taken', id: entry.id, bytes: event.data.length });
    } else {
      const again = Math.min(entry.again ?? 0, event.data.length);
      if (again) {
        entry.again! -= again;
        this.host?.send({ type: 'taken', id: entry.id, bytes: again });
      }
      if (again < event.data.length) this.show(entry, event.data.subarray(again));
    }
  }

  /** F-174-T25: `ssh` refused the host's key: what the page needs to say so. Only the owner's own `ssh` can accept one. */
  private async keyRefused(entry: Entry, state: HostKeyTrouble['state']): Promise<void> {
    const { id, label, path: cwd } = entry;
    const { alias, env, answered } = entry.ssh!;
    clearTimeout(answered);
    const look = (entry.ssh!.look = new AbortController());
    let key: Awaited<ReturnType<typeof lookAtHostKey>>;
    if (state === 'unknown')
      try {
        key = await lookAtHostKey(this.deps.guard!(hostKeyCommand(alias)), { cwd, env, signal: look.signal });
      } catch {
        // Without the guard, or without the program, there is no fingerprint to show.
      }
    this.hostKeys.set(id, { id, label, alias, state, ...key });
    if (this.hostKeys.size > MAX_TERMINALS) this.hostKeys.delete(this.hostKeys.keys().next().value!);
  }

  /** The other side counts as answered once its words stand: a `ssh` that failed ends right after its own. */
  private answering(entry: Entry, data: Buffer): void {
    const { ssh } = entry;
    if (!ssh || !ssh.start.see(data) || ssh.answered) return;
    ssh.answered = setTimeout(() => {
      if (entry.ssh?.look) return;
      entry.ssh = undefined;
      for (const client of entry.viewers) client.send(CONNECTED);
    }, ANSWERED_MS);
    ssh.answered.unref();
  }

  /** A login shell may call itself "-zsh". */
  private isShell(name: string): boolean {
    return name.replace(/^-/, '') === basename(loginShell(terminalEnv(this.deps.env ?? process.env)));
  }

  private handleJoined(event: Extract<HostEvent, { type: 'joined' }>): void {
    const otherHost = this.hostInstance !== undefined && this.hostInstance !== event.instance;
    this.hostInstance = event.instance;
    this.joins++;
    this.rejoining = false;
    this.protocolMismatch = Boolean(event.protocolMismatch);
    const present = new Set(event.terminals.map((t) => t.id));
    for (const entry of [...this.entries.values()]) {
      if (present.has(entry.id)) continue;
      if (entry.pendingOpen) {
        // Asked before the host was there, or it crossed with the end of a connection.
        if (this.protocolMismatch) this.ended(entry, null, OTHER_HOST);
        else this.host?.send({ type: 'open', id: entry.id, ...entry.pendingOpen });
      } else if (otherHost && entry.open) this.lost(entry);
    }
    for (const t of event.terminals) {
      const known = this.knownOpen.get(t.id);
      const entry = this.entries.get(t.id);
      if (this.ending.has(t.id)) continue;
      if (this.written.has(t.id) || known?.ended) this.taken(t.id);
      else if (entry) this.joinedAgain(entry, t);
      else this.entries.set(t.id, this.rebuilt(t, known, Boolean(event.protocolMismatch)));
    }
    this.reconcileLost(present);
  }

  /** A connection that broke, while the host and this service went on. */
  private joinedAgain(entry: Entry, t: JoinedTerminal): void {
    // The host sends from its first byte that was not confirmed; what came before the break has been shown.
    entry.again = Math.max(0, entry.bytesOut - t.bytesOut);
    entry.keeps = true;
    if (entry.pendingOpen) this.heard({ type: 'opened', id: entry.id });
    for (const client of entry.viewers) client.send(JSON.stringify({ rejoining: false }));
  }

  /** A terminal from before this service. Its note counts only for one that the database knows: it is the host's word. */
  private rebuilt(t: JoinedTerminal, known: OpenTerminalRecord | undefined, otherProtocol: boolean): Entry {
    const note = known && parseNote(t.note);
    const agent = TERMINAL_AGENTS.find((a) => a.id === note?.agent)?.id;
    const started = known?.started ?? new Date(this.now()).toISOString();
    const status = agent ? { now: new AgentStatus(Date.parse(started)), told: '' } : undefined;
    if (t.front) {
      // Whether the agent ran before is not known: with the shell in front it counts as ended, until it starts.
      if (this.isShell(t.front)) status?.now.front(false);
      status?.now.front(this.isShell(t.front));
    }
    if (!known) this.reportUnknown(t.id);
    return {
      id: t.id,
      folder: note?.folder ?? '',
      ...(note?.within && { within: note.within }),
      label: note?.label ?? known?.label ?? '',
      ...(note?.host && { host: note.host }),
      ...(agent && { agent }),
      ...(agent && note?.conversation && { conversation: note.conversation }),
      ...(status && { status }),
      ...(!known && { unknown: true as const }),
      ...(known?.unguarded && { unguarded: true as const }),
      ...(otherProtocol && { otherProtocol: true as const }),
      path: known?.folder ?? '',
      device: known?.device ?? '',
      started,
      sortieId: known?.sortieId ?? '',
      open: true,
      // As if shown: the page's emulator must not answer the old questions in the kept output.
      joined: true,
      opened: { done: () => {}, fail: () => {} },
      kept: [],
      keptBytes: 0,
      wroteAt: t.wroteAt,
      bytesIn: t.bytesIn,
      bytesOut: t.bytesOut,
      viewers: new Set(),
      size: { cols: t.cols, rows: t.rows },
      mains: new Map(Object.entries(known?.mains ?? {})),
    };
  }

  private reportUnknown(id: string): void {
    if (this.reportedUnknown.has(id)) return;
    this.reportedUnknown.add(id);
    const said = Promise.resolve(this.deps.record.unknown?.({ id, seenAt: new Date(this.now()).toISOString() }));
    this.track(said, 'Unknown terminal not recorded');
  }

  /** Waited for by `list` and at the end; a failure is said in the log and stops nothing. */
  private track(work: Promise<unknown>, failed: string): void {
    const done = work.then(
      () => {},
      (e: unknown) => console.error(`${failed}: ${e instanceof Error ? e.message : String(e)}`),
    );
    this.closing.add(done);
    void done.finally(() => this.closing.delete(done));
  }

  /** The end is in the ledger: the host may drop the exit, and the database the id. */
  private taken(id: string): void {
    if (this.host?.leave) this.host.send({ type: 'takeExit', id });
    this.knownOpen.delete(id);
    if (this.deps.open) this.track(this.deps.open.forget(id), 'Terminal id not removed');
  }

  private lost(entry: Entry): void {
    if (entry.sortieId) this.ended(entry, null);
    // One still on its way into the ledger goes on by itself, to the next host.
    else if (entry.open) this.entries.delete(entry.id);
  }

  /** Writes the end of each terminal that the database has as open and nobody holds: lost with a host or the Mac. */
  private reconcileLost(present: ReadonlySet<string>): void {
    for (const [id, { sortieId, folder, device, started, mains, ended }] of [...this.knownOpen]) {
      if (present.has(id) || this.entries.has(id) || this.ending.has(id)) continue;
      if (ended) this.taken(id);
      else
        this.writeEnd({ id, sortieId, folder, device, started, exitCode: null, bytesIn: null, bytesOut: null }, mains);
    }
  }

  private appendKept(entry: Entry, data: Buffer): void {
    entry.kept.push(data);
    entry.keptBytes += data.length;
    while (entry.keptBytes > KEEP_BYTES) {
      const first = entry.kept[0]!;
      const over = entry.keptBytes - KEEP_BYTES;
      if (first.length <= over) entry.kept.shift();
      else entry.kept[0] = first.subarray(over);
      entry.keptBytes -= Math.min(first.length, over);
    }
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

  /** F-174-T51: tells the pages when the program does not find the conversation it was asked to continue. */
  private seeking(entry: Entry, data: Buffer): void {
    const { seeks } = entry;
    if (!seeks) return;
    seeks.left -= data.length;
    if (seeks.look(data)) {
      entry.gone = true;
      for (const client of entry.viewers) client.send(JSON.stringify({ gone: true }));
    } else if (seeks.left > 0) return;
    entry.seeks = undefined;
  }

  private show(entry: Entry, data: Buffer): void {
    if (entry.status) {
      entry.status.now.see(data, this.now());
      this.says(entry);
      clearTimeout(entry.status.quiet);
      entry.status.quiet = setTimeout(() => this.says(entry), WORKING_MS + 50);
      entry.status.quiet.unref();
    }
    this.answering(entry, data);
    this.seeking(entry, data);
    this.typeSoon(entry, data);
    entry.bytesOut += data.length;
    this.appendKept(entry, data);
    // The shell writes on only as fast as the slowest page reads.
    const waits: Promise<void>[] = [];
    for (const client of entry.viewers) {
      if (client.readyState !== WebSocket.OPEN) continue;
      const sent = new Promise<void>((done) => client.send(data, () => done()));
      if (client.bufferedAmount > MAX_BEHIND) waits.push(sent);
    }
    const { joins } = this;
    const taken = () => {
      if (this.joins === joins) this.host?.send({ type: 'taken', id: entry.id, bytes: data.length });
    };
    if (waits.length) void Promise.all(waits).then(taken);
    else taken();
  }

  private ended(entry: Entry, exitCode: number | null, error?: string, takeExit = false): void {
    if (!this.entries.delete(entry.id)) return;
    entry.open = false;
    entry.pendingOpen = undefined;
    this.untype(entry);
    clearTimeout(entry.status?.quiet);
    clearTimeout(entry.status?.hold);
    clearTimeout(entry.ssh?.answered);
    entry.ssh?.look?.abort();
    entry.opened.fail(new TerminalRefused(503, error ?? 'The terminal ended.'));
    for (const client of entry.viewers) {
      client.send(JSON.stringify({ exit: exitCode }));
      client.close(1000);
    }
    const { id, sortieId, path: folder, device, started, bytesIn, bytesOut } = entry;
    if (sortieId) this.writeEnd({ id, sortieId, folder, device, started, exitCode, bytesIn, bytesOut }, entry.mains);
    // One that the database does not know has no opening in the ledger to end.
    else if (takeExit) this.host?.send({ type: 'takeExit', id });
  }

  /**
   * The end goes into the ledger, and only then may the host drop the exit: a service that stops in between leaves it to
   * the next one. `packed-refs` stays writable for the worktrees, so `main` is compared once the shell is gone.
   */
  private writeEnd(end: Omit<TerminalEnd, 'ended'>, mains: Entry['mains'] | Record<string, string>): void {
    const { id } = end;
    this.ending.add(id);
    const at = new Date(this.now()).toISOString();
    const work = async () => {
      try {
        const before = mains instanceof Map ? mains : new Map(Object.entries(mains));
        const mainMoved = (await this.deps.mains?.moved(before)) ?? [];
        for (const repo of mainMoved) this.mainMoved.add(repo);
        await this.deps.record.close({ ...end, ended: at, ...(mainMoved.length && { mainMoved }) });
        this.written.add(id);
      } finally {
        this.ending.delete(id);
      }
      this.taken(id);
    };
    this.track(work(), 'Terminal end not recorded');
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
