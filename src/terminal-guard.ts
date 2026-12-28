/**
 * F-174-T29: the guard around every terminal (docs/decisions/web-terminals.md, section 2; owner 2026-12-22: "3 y"). A
 * macOS sandbox refuses writes to NERV's install folder and the primary checkouts, whatever folder the shell is in, and
 * closes NERV's data folder: whoever types here, a lost phone too, does not open NERV's token from the terminal itself.
 * It stops mistakes, the owner's or an agent's; it is not a wall against a program that asks another app, outside the
 * guard, to write or read: that app reaches the data folder too.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { besideJobsGitEnv } from './coding-job.ts';
import { escapeSbString } from './eva-runner.ts';

const SANDBOX = '/usr/bin/sandbox-exec';

export interface GuardPlaces {
  /** NERV's install and the checkout it runs from: nothing in them is written. */
  installs: readonly string[];
  /** NERV's data folder, with its tokens, keys and conversations: neither read nor written. */
  data: string;
  /** The primary checkouts: only what their worktrees need of `.git` is written. */
  primaries: readonly string[];
}

/** A path as the profile's string: whatever its name, it cannot end the string and add a rule. */
const quoted = (path: string): string => `"${escapeSbString(path)}"`;
const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

/**
 * What a commit, a branch, a worktree and a fetch write in the repository's `.git`. Not the config, the hooks, the index
 * and HEAD of the primary checkout, nor its `main`, also not by a prepared folder in the place of `refs/heads`.
 * `packed-refs` has to be here, so a program that edits that file by hand can still move `main`: `mainMoved` looks for
 * it afterwards.
 */
const gitWrites = (repo: string): string => {
  const git = join(repo, '.git');
  const folders = ['objects', 'refs', 'logs', 'worktrees'].map((x) => join(git, x));
  const inside = folders.map((p) => `(subpath ${quoted(p)})`);
  const whole = [...folders, join(git, 'refs/heads')].map((p) => `(literal ${quoted(p)})`);
  const files = ['packed-refs', 'packed-refs.lock', 'packed-refs.new'].map((x) => `(literal ${quoted(join(git, x))})`);
  const main = ['main', 'main.lock'].map((x) => `(literal ${quoted(join(git, 'refs/heads', x))})`);
  return [
    `(allow file-write* ${[...inside, ...files].join(' ')})`,
    `(deny file-write* ${main.join(' ')})`,
    `(deny file-write-unlink ${whole.join(' ')})`,
    ...pointers(git),
  ].join('\n');
};

/**
 * What ties each worktree of today to its repository. Pointed at another folder it would bring that folder's config and
 * hooks along, and they would run in the owner's own shell, or in NERV, at the next git command there. It can be removed
 * (`git worktree remove`) but not written, nor put back from a folder prepared elsewhere. A worktree made in the
 * terminal itself is not covered.
 */
function pointers(git: string): string[] {
  const all = join(git, 'worktrees');
  const names = existsSync(all) ? readdirSync(all) : [];
  const files: string[] = [];
  const folders: string[] = [];
  for (const own of names.map((name) => join(all, name))) {
    files.push(...['commondir', 'gitdir', 'config.worktree'].map((x) => join(own, x)));
    folders.push(own);
    const link = join(own, 'gitdir');
    if (!existsSync(link)) continue;
    const dotGit = real(resolve(own, readFileSync(link, 'utf8').trim()));
    files.push(dotGit);
    folders.push(dirname(dotGit));
  }
  if (!names.length) return [];
  const literals = (paths: string[]) => paths.map((p) => `(literal ${quoted(p)})`).join(' ');
  return [
    `(deny file-write-create ${literals([...files, ...folders])})`,
    `(deny file-write-data ${literals(files)})`,
    `(deny file-write-unlink ${literals([...new Set([all, ...folders.filter((p) => dirname(p) !== all).flatMap(above)])])})`,
  ];
}

/** The folders above a protected one: renaming one of them would carry it out of the profile. */
function above(path: string): string[] {
  const out: string[] = [];
  for (let at = dirname(path); at !== dirname(at); at = dirname(at)) out.push(at);
  return out;
}

/**
 * Nothing outside the terminal gets a signal from it: SIGUSR1 makes a Node process, NERV's service too, open its
 * debugger, and whoever connects there runs code outside this guard.
 */
const NO_SIGNALS = ['(deny signal)', '(allow signal (target same-sandbox))'];

/** What every profile refuses; of the primary checkouts, those in `open` get the git writes their worktrees need. */
const refusals = ({ installs, data, primaries }: GuardPlaces, open: readonly string[] = primaries): string[] => {
  const kept = [...new Set([...installs, data, ...primaries])];
  const parents = [...new Set(kept.flatMap(above))];
  return [
    `(deny file-write* ${kept.map((p) => `(subpath ${quoted(p)})`).join(' ')})`,
    `(deny file-read-data (subpath ${quoted(data)}))`,
    // F-174-T72: connecting to a Unix socket is not a file read; deny outbound sockets and hard links in the data folder.
    `(deny network-outbound (literal ${quoted(join(data, 'terminals/host.sock'))}) (subpath ${quoted(data)}))`,
    `(deny file-link (subpath ${quoted(data)}))`,
    `(deny file-write-unlink ${parents.map((p) => `(literal ${quoted(p)})`).join(' ')})`,
    // An install that is also a primary checkout stays closed as a whole.
    ...open.filter((p) => !installs.includes(p)).map(gitWrites),
    ...primaries.filter((p) => !open.includes(p)).flatMap((p) => pointers(join(p, '.git'))),
    ...NO_SIGNALS,
  ];
};

/** The profile of an ordinary terminal: everything a shell may do, except writing to the protected places. */
const guardProfile = (places: GuardPlaces): string =>
  ['(version 1)', '(allow default)', ...refusals(places)].join('\n');

/**
 * The profile of the Codex button's window (owner 2026-12-22: "1a"): Codex runs there with its own sandbox off, because
 * macOS refuses one sandbox inside another, so this one lets it write only in the chosen worktree, that repository's git
 * data, Codex's own folder and the temporary folders.
 */
function codexProfile(places: GuardPlaces, worktree: string, repo: string, codexHome: string): string {
  const temporary = [tmpdir(), '/private/tmp', '/private/var/tmp'].map(real);
  const open = [worktree, codexHome, ...temporary].map((p) => `(subpath ${quoted(real(p))})`);
  const devices = '(literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$")';
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* ${open.join(' ')} ${devices})`,
    ...refusals(places, [repo]),
  ].join('\n');
}

/**
 * Codex with its own sandbox off: written only here, so it cannot start without the profile around it. `--no-daemon`:
 * else it uses the Codex server that may already run outside the guard, and its commands would have no sandbox at all.
 */
export const CODEX = ['codex', '--no-daemon', '--sandbox', 'danger-full-access'];

/**
 * F-174-T64: the names of the shared services' places and of the flags that keep them shut, as Claude Code, Codex,
 * OpenCode and agy had them when read on 2026-12-23. Another version of a program is looked at for them.
 */
export const KNOWN_NAMES: Readonly<Record<string, readonly string[]>> = {
  claude: ['cc-daemon-'],
  codex: ['app-server-control', '--no-daemon'],
  opencode: ['--standalone', 'pty', 'service'],
  agy: ['--no-server'],
};

export interface OpenCodePlaces {
  /** OpenCode's state and config folders. */
  folders: readonly string[];
  /** The fixed ports of its background service. */
  ports: readonly number[];
}

/** As OpenCode 2.1.2 finds them: 49374 for its released versions, 49375 for one built by hand. */
function openCodePlaces(): OpenCodePlaces {
  const home = homedir();
  const { XDG_STATE_HOME, XDG_CONFIG_HOME } = process.env;
  const bases = [join(home, '.local/state'), join(home, '.config'), XDG_STATE_HOME, XDG_CONFIG_HOME];
  return {
    folders: [...new Set(bases.filter((x): x is string => !!x && isAbsolute(x)))].map((x) => join(real(x), 'opencode')),
    ports: [49374, 49375],
  };
}

const SERVICE_FILE = /^service(?:-([A-Za-z0-9._-]{1,80}))?\.json$/;
const MAX_SERVICE_FILE = 64 * 1024;

/** A small ordinary file as JSON. Never a pipe, which would hold NERV until somebody writes to it. */
function readService(path: string): { port?: unknown; url?: unknown } {
  const file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const found = fstatSync(file);
    if (!found.isFile() || found.size > MAX_SERVICE_FILE) return {};
    return (JSON.parse(readFileSync(file, 'utf8')) ?? {}) as { port?: unknown; url?: unknown };
  } finally {
    closeSync(file);
  }
}

/**
 * The ports of OpenCode's services beside the usual ones: the one the owner set, the one a running service wrote down,
 * and the one that another version (`service-<version>.json`) counts from its name. Nothing else of these files, which
 * also hold a password, is kept.
 */
function servicePorts(folder: string): number[] {
  const ports: unknown[] = [];
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => SERVICE_FILE.test(name)) : [];
  for (const name of names.slice(0, 20)) {
    const version = SERVICE_FILE.exec(name)?.[1];
    if (version)
      ports.push(10_000 + (parseInt(createHash('sha1').update(version).digest('hex').slice(0, 8), 16) % 50_000));
    try {
      const { port, url } = readService(join(folder, name));
      ports.push(port);
      if (typeof url === 'string') ports.push(Number(new URL(url).port));
    } catch {
      // Not readable as one: the file itself is closed all the same.
    }
  }
  return ports.filter((x): x is number => Number.isInteger(x) && (x as number) > 0 && (x as number) < 65_536);
}

/**
 * A server that Codex, OpenCode or Claude shares between its windows may run outside the guard, and would run there
 * what one in the terminal hands it. Codex's sockets are closed. OpenCode's service is closed twice: the files with
 * its address and password, also of the one that keeps its terminals (`pty`), and its port. The port also covers a
 * file elsewhere, and none starts there from inside either: it would leave its terminal and outlive it. `opencode
 * --standalone` works. Claude's takes sessions started with `--bg` or in its agent view: its sockets, and its folder
 * with the key and the jobs.
 */
function noSharedServers(codexHome: string, { folders, ports }: OpenCodePlaces, claudeHome: string): string {
  const daemon = join(real(claudeHome), 'daemon');
  const codex = real(codexHome);
  const own = folders.map(real);
  const names = '(regex #"/service[^/]*\\.json[^/]*$")';
  const sockets = ['app-server-control', 'ipc'].map((x) => join(codex, x));
  const kept = [...sockets, daemon, ...own.flatMap((p) => [p, join(p, 'pty')])];
  const literals = [...new Set(kept.flatMap((p) => [p, ...above(p)]))];
  const inSockets = [...sockets.map((p) => `(subpath ${quoted(p)})`), '(regex #"/cc-daemon-[0-9]+(/|$)")'].join(' ');
  const closed = [...new Set([...ports, ...own.flatMap(servicePorts)])];
  // One of the web's own ports, say: closed for every address it would cut the terminal off from the web.
  const host = (port: number) => (port < 1024 ? 'localhost' : '*');
  const at = (side: string) => closed.map((port) => `(${side} ip "${host(port)}:${port}")`).join(' ');
  return [
    `(deny network-outbound (literal ${quoted(join(codex, 'app-server-control/app-server-control.sock'))}))`,
    `(deny network-outbound (subpath ${quoted(join(codex, 'ipc'))}))`,
    ...own.map((p) => `(deny file-read-data file-write* (require-all (subpath ${quoted(p)}) ${names}))`),
    `(deny file-read-data file-write* (subpath ${quoted(daemon)}))`,
    `(deny network-outbound network-bind (regex #"/cc-daemon-[0-9]+/"))`,
    // Under another name, or in a folder with another name, a socket or a file would be open again.
    `(deny file-write-unlink file-link ${inSockets})`,
    `(deny file-write-unlink ${literals.map((p) => `(literal ${quoted(p)})`).join(' ')})`,
    `(deny network-outbound ${at('remote')})`,
    `(deny network-bind ${at('local')})`,
  ].join('\n');
}

/**
 * Git's settings for these terminals, through its environment: a branch from `origin/main` would write its upstream in
 * the repository's config, which is closed, so it gets none and the command does not fail halfway.
 */
export const GUARDED_GIT = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'branch.autoSetupMerge',
  GIT_CONFIG_VALUE_0: 'false',
};

export interface Guard {
  shell(command: string[]): string[];
  codex(worktree: string, repo: string, command?: string[]): string[];
  /** Where `main` of each primary checkout points. */
  mains(): Promise<Map<string, string>>;
  /** The names of the primary checkouts whose `main` moved since. */
  moved(before: ReadonlyMap<string, string>): Promise<string[]>;
}

/** The guard of this base, or undefined where there is no macOS sandbox: then no terminal opens. */
export function terminalGuard(
  places: () => GuardPlaces,
  codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex'),
  openCode = openCodePlaces(),
  claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
): Guard | undefined {
  if (process.platform !== 'darwin' || !existsSync(SANDBOX)) return undefined;
  const now = (): GuardPlaces => {
    const { installs, data, primaries } = places();
    return { installs: installs.map(real), data: real(data), primaries: primaries.map(real) };
  };
  return {
    shell: (command) => [
      SANDBOX,
      '-p',
      `${guardProfile(now())}\n${noSharedServers(codexHome, openCode, claudeHome)}`,
      ...command,
    ],
    codex: (worktree, repo, command = CODEX) => {
      const kept = now();
      const at = real(worktree);
      const primary = real(repo);
      if (!kept.primaries.includes(primary)) throw new Error('Codex opens only in a worktree of a listed repository.');
      if ([...kept.installs, kept.data, ...kept.primaries].some((p) => at === p || at.startsWith(p + sep)))
        throw new Error('Codex does not open in a protected folder.');
      const profile = `${codexProfile(kept, at, primary, codexHome)}\n${noSharedServers(codexHome, openCode, claudeHome)}`;
      return [SANDBOX, '-p', profile, ...command];
    },
    mains: () => mainRefs(now().primaries),
    moved: async (before) => (await mainMoved(before)).map((p) => basename(p)),
  };
}

const run = promisify(execFile);
const git = (repo: string, ...args: string[]): Promise<string | undefined> =>
  run('git', ['-C', repo, ...args], { env: besideJobsGitEnv(repo, process.env) }).then(
    (r) => r.stdout.trim(),
    () => undefined,
  );
const mainOf = (repo: string) => git(repo, 'rev-parse', '--verify', '-q', 'refs/heads/main');

/** Where `main` of each primary checkout points, taken when a terminal opens. */
export async function mainRefs(primaries: readonly string[]): Promise<Map<string, string>> {
  const found = await Promise.all(primaries.map(async (p) => [p, await mainOf(p)] as const));
  return new Map(found.flatMap(([p, sha]) => (sha ? [[p, sha] as const] : [])));
}

/**
 * The primary checkouts whose `main` moved since then to a commit that is not in `origin/main`. A pull done outside the
 * terminal meanwhile moves it too, but only to what `origin/main` holds, so it gives no warning.
 */
export async function mainMoved(before: ReadonlyMap<string, string>): Promise<string[]> {
  const moved = await Promise.all(
    [...before].map(async ([repo, sha]) => {
      const now = await mainOf(repo);
      if (now === sha) return false;
      return !now || (await git(repo, 'merge-base', '--is-ancestor', now, 'refs/remotes/origin/main')) === undefined;
    }),
  );
  return [...before.keys()].filter((_, i) => moved[i]);
}
