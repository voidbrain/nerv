/**
 * F-174-T16: git for the Git window of the Coding page, in the projects NERV knows and their worktrees, by the rules
 * agents have: no commit and no push on the main branch, no force-push, nothing of the history rewritten, and a project's
 * own checkout stays as it is. docs/decisions/coding-git-panel.md has the whole of it. In short:
 * - no path, commit or option comes from the page: a place is an id, a file its number in the list, a branch one of the
 *   list or a new name of plain letters;
 * - git gets its arguments as a list, its folders by name (B-376, B-390) and no setting that starts a program: no hook,
 *   filter, fsmonitor, signing or submodule. Only a push runs the checkout's own hooks, the push guard among them;
 * - a project whose own settings hold anything but the plain ones of `PLAIN` is refused.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  gitCommandEnv,
  openNoLinks,
  refWriteGitEnvAsync,
  withGitConfig,
  type AllowedCodingRepo,
} from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { closedByName } from './file-names.ts';
import {
  MAX_BRANCH,
  MAX_MESSAGE,
  whyNot,
  type GitFile,
  type GitPlace,
  type GitStatus,
  type GitWhy,
} from './git-view.ts';
import { isRemoteGitArgs, runRemoteGitAsync } from './remote-git.ts';
import { terminalFolders } from './terminals.ts';
import { BRANCH, CompareError, filtersOff, worktrees } from './version-compare.ts';

const LOCAL_MS = 20_000;
const FETCH_MS = 60_000;
/** As long as a coding job's push, whose hook may have to look through much; also for what writes files. */
const WRITE_MS = 120_000;
/** Git ended in the middle of a change takes its locks away first. */
const KILL_AFTER_MS = 3000;
const MAX_OUTPUT = 16 * 1024 * 1024;
const MAX_SAID = 64 * 1024;
const MAX_DETAIL = 600;
export const MAX_GIT_FILES = 500;
const MAX_BRANCHES = 1000;

// Never 502 or 504: to the page they say that NERV itself is gone.
const WHY = {
  off: [403, 'Git opens only from the dashboard or a paired phone, while terminals are on.'],
  rules: [403, 'Your rules in NERV refuse this.'],
  asked: [400, 'This is not something the Git window asks for.'],
  gone: [404, 'NERV has no such project or worktree.'],
  busy: [409, 'Git is already at work in this project: try again in a moment.'],
  stale: [409, 'Something changed here meanwhile: look at the list again.'],
  primary: [409, "The project's own checkout stays on its main branch, as it is."],
  job: [409, 'This worktree belongs to a coding job.'],
  underway: [409, 'A merge or a rebase is not finished here.'],
  'no-branch': [409, 'This worktree is on no branch: make one first.'],
  main: [409, 'Nothing is committed or pushed on the main branch: make a branch.'],
  nothing: [409, 'There is nothing to do.'],
  behind: [409, 'The branch at the origin has newer commits: pull first.'],
  diverged: [409, 'Both this branch and the one at the origin have commits of their own.'],
  'no-remote': [409, 'This branch is not at the origin.'],
  'no-origin': [409, 'This project has no origin to ask.'],
  settings: [409, "The project's own Git settings hold one that NERV does not know to be harmless."],
  address: [409, 'NERV does not ask an address of this kind.'],
  filter: [409, 'Files here are kept with Git LFS or another filter, which NERV does not run.'],
  partial: [409, 'This is a partial clone: some of its files are only at the origin.'],
  submodules: [409, 'There is a repository inside this one (a submodule), where NERV does not work.'],
  name: [400, 'This is no name for a new branch.'],
  exists: [409, 'There is a branch or a folder with that name already.'],
  message: [400, 'Write what the commit is about.'],
  identity: [409, 'Git does not know your name and e-mail address yet.'],
  overwrites: [409, 'Files changed here are in the way.'],
  rejected: [409, 'The origin did not take the push.'],
  'sign-in': [409, 'The origin did not let NERV in.'],
  offline: [409, 'The origin cannot be reached.'],
  slow: [409, 'Git took too long, so NERV ended it.'],
  large: [409, 'Too much changed here for this window.'],
  failed: [409, 'Git could not do this.'],
} as const satisfies Record<string, readonly [number, string]> & Record<GitWhy, readonly [number, string]>;

export class GitRefused extends Error {
  readonly status: number;
  readonly code: keyof typeof WHY;
  /** What git itself said, with secrets hidden. */
  readonly detail: string | undefined;
  constructor(code: keyof typeof WHY, detail?: string) {
    super(WHY[code][1]);
    this.status = WHY[code][0];
    this.code = code;
    this.detail = detail;
  }
}

/** A folder git may work in, as NERV found it: never as the page or the folder itself says. */
export interface GitFolder extends GitPlace {
  path: string;
  repo: AllowedCodingRepo;
}

/** The worktrees of the projects in NERV's configuration, then their own checkouts. NERV's install is never among them. */
export function gitFolders(options: {
  home: string;
  repos: readonly AllowedCodingRepo[];
  installs: readonly string[];
}): GitFolder[] {
  const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));
  const installs = options.installs.map(real);
  const repos = options.repos.filter((r) => !installs.includes(real(r.localPath)));
  return terminalFolders({ ...options, repos }).flatMap(({ id, label, path }) => {
    const repo = repos.find((r) => id === r.id || id.slice(0, id.lastIndexOf('/')) === r.id);
    if (!repo) return [];
    const kind = id === repo.id ? 'primary' : basename(path).startsWith('job-') ? 'job' : 'worktree';
    return [{ id, label, path, kind, repo }];
  });
}

class GitFailed extends Error {
  readonly exit: number | null;
  readonly said: string;
  constructor(exit: number | null, said: string) {
    super('git failed');
    this.exit = exit;
    this.said = said;
  }
}

interface Call {
  cwd: string;
  env: NodeJS.ProcessEnv;
  ms?: number;
  input?: string;
}

/** A fetch or a push: it goes with everything it started at its time's end, and also when NERV dies meanwhile. */
async function remoteGit(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, ms: number): Promise<string> {
  const limits = { timeoutMs: ms, graceMs: KILL_AFTER_MS, outputBound: MAX_OUTPUT };
  const r = await runRemoteGitAsync(['--no-pager', ...args], { cwd, env, ...limits });
  if (r.timedOut) throw new GitRefused('slow');
  if (r.outputExceeded) throw new GitRefused('large');
  if (r.spawnError !== undefined) throw new Error(r.spawnError);
  if (r.status !== 0) throw new GitFailed(r.status, r.err.slice(0, MAX_SAID));
  return r.out;
}

/** Git with these arguments, ended with everything it started when its time is over. */
function git(args: readonly string[], { cwd, env, ms = LOCAL_MS, input = '' }: Call): Promise<string> {
  if (isRemoteGitArgs(args)) return remoteGit(args, cwd, env, ms);
  return new Promise((done, fail) => {
    const windows = process.platform === 'win32';
    const child = spawn('git', ['--no-pager', ...args], { cwd, env, detached: !windows, windowsHide: true });
    const out: Buffer[] = [];
    let size = 0;
    let said = '';
    let over: 'slow' | 'large' | undefined;
    const signal = (name: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        if (windows) child.kill(name);
        else process.kill(-child.pid, name);
      } catch {
        // It has ended meanwhile.
      }
    };
    let last: NodeJS.Timeout | undefined;
    const end = (why: 'slow' | 'large') => {
      if (over) return;
      over = why;
      signal('SIGTERM');
      last = setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS);
    };
    const timer = setTimeout(() => end('slow'), ms);
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > MAX_OUTPUT) end('large');
      else out.push(part);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (part: string) => {
      if (said.length < MAX_SAID) said += part;
    });
    // Git ended before it read all of it; its exit says why.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.once('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      clearTimeout(last);
      if (over) fail(new GitRefused(over));
      else if (code === 0) done(Buffer.concat(out).toString('utf8'));
      else fail(new GitFailed(code, said));
    });
  });
}

const SCHEMES = ['https', 'http', 'ssh', 'git', 'file'];
/** A web, ssh, git or file address, `host:path`, or a folder on this computer; never `<helper>::<address>`. */
function knownAddress(url: string): boolean {
  const scheme = url.indexOf('://');
  if (scheme >= 0) return SCHEMES.includes(url.slice(0, scheme));
  return !url.startsWith('-') && !url.split('/')[0]!.includes('::');
}

/** A path as it is on the disk, its links followed as far as it is there. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const up = dirname(path);
    return up === path ? path : join(real(up), basename(path));
  }
}
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);
/** Whether a real path lies in a worktree, where an agent writes: by the folders they are in, else by its `.git` file. */
function inWorktree(path: string): boolean {
  if (path.split(sep).some((part) => part.endsWith('.worktrees'))) return true;
  if (path.includes(join(sep, '.claude', 'worktrees'))) return true;
  for (let at = path; ; at = dirname(at)) {
    if (lstatSync(join(at, '.git'), { throwIfNoEntry: false })?.isFile()) return true;
    if (at === dirname(at)) return false;
  }
}
/** The folder an address names on this computer; undefined for one elsewhere. */
function localFolder(url: string, from: string): string | undefined {
  if (url.startsWith('file://')) return fileURLToPath(url);
  const [colon, slash] = [url.indexOf(':'), url.indexOf('/')];
  if (colon > 1 && (slash < 0 || colon < slash)) return undefined;
  // Git reads `~` in the address of a repository on this computer too; another person's folder is not one to ask.
  if (/^~[^/]/.test(url)) throw new Error('no folder of the owner');
  return url === '~' || url.startsWith('~/') ? join(homedir(), url.slice(1)) : resolve(from, url);
}

/** What git and `ssh` need of the service's environment. Nothing else of it, NERV's secrets say, reaches them or a hook. */
const KEPT_ENV = [
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'SSH_AUTH_SOCK',
  'XDG_CONFIG_HOME',
  'SystemRoot',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'ProgramData',
  'TEMP',
  'TMP',
];
const ownEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(KEPT_ENV.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))),
  PATH: gitCommandEnv().PATH,
  LC_ALL: 'C',
  GIT_LITERAL_PATHSPECS: '1',
  // A partial clone would ask its origin in the middle of any command, past the check of its settings.
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1',
  // Any other kind of address would start the program `git-remote-<kind>`.
  GIT_ALLOW_PROTOCOL: SCHEMES.join(':'),
  GIT_TERMINAL_PROMPT: '0',
  SSH_ASKPASS_REQUIRE: 'never',
});

/** For every call: nothing that starts a program, asks, goes into a submodule or cleans up in the background. */
const QUIET = {
  'branch.autoSetupMerge': 'false',
  'commit.gpgSign': 'false',
  'core.longpaths': 'true',
  'core.untrackedCache': 'false',
  'fetch.pruneTags': 'false',
  'fetch.recurseSubmodules': 'false',
  'gc.auto': '0',
  'log.showSignature': 'false',
  'maintenance.auto': 'false',
  'merge.autoStash': 'false',
  'protocol.ext.allow': 'never',
  'push.followTags': 'false',
  'push.gpgSign': 'false',
  'push.recurseSubmodules': 'no',
  'submodule.recurse': 'false',
  'tag.gpgSign': 'false',
  'worktree.useRelativePaths': 'false',
};

/**
 * The settings a project may have of its own; with any other it is refused. An agent may have written them, git knows
 * hundreds and gets new ones, and many of them start a program, take in another file or change what a command does.
 */
const PLAIN = new Set([
  ...['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode'].map(
    (name) => `core.${name}`,
  ),
  ...['symlinks', 'autocrlf', 'eol', 'safecrlf', 'quotepath', 'longpaths'].map((name) => `core.${name}`),
  // Only a push runs hooks, and only from a folder in the project's own checkout (`ownHooks`); elsewhere none runs.
  'core.hookspath',
  'extensions.objectformat',
  // A partial clone; `canWrite` and GIT_NO_LAZY_FETCH are for it.
  'extensions.partialclone',
  'remote.*.promisor',
  'remote.*.partialclonefilter',
  'user.name',
  'user.email',
  'pull.rebase',
  'pull.ff',
  'push.default',
  'push.autosetupremote',
  'fetch.prune',
  'merge.conflictstyle',
  'remote.pushdefault',
  ...['url', 'pushurl', 'fetch', 'prune', 'gh-resolved'].map((name) => `remote.*.${name}`),
  ...['remote', 'merge', 'pushremote', 'rebase', 'description'].map((name) => `branch.*.${name}`),
  // Notes of editors and of GitHub's own program, which git does not read.
  ...['vscode-merge-base', 'gh-merge-base', 'github-pr-owner-number'].map((name) => `branch.*.${name}`),
  'submodule.active',
  'submodule.*.url',
  'submodule.*.active',
  'lfs.repositoryformatversion',
]);
/** `<section>.<middle>.<name>` with `middle` in the place of what a person or an address wrote there. */
function named(key: string, middle: string): string {
  const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
  return first === last ? key : `${key.slice(0, first)}.${middle}${key.slice(last)}`;
}

interface Repository {
  folder: GitFolder;
  /** Git in the project's own checkout, its hooks off. */
  own: (args: readonly string[], more?: Pick<Call, 'ms' | 'input'>) => Promise<string>;
  /** Git in the folder asked for, which may be the same. */
  here: Repository['own'];
  /** A push, from the project's own checkout with its own hooks. */
  push: (args: readonly string[]) => Promise<string>;
  /** Git's data about the folder, and the project's. */
  admin: string;
  common: string;
  filters: boolean;
  /** A partial clone: some of its files are only at the origin. */
  partial: boolean;
}

/** Exit code 1 of a question is an answer: none. */
const ask = (answer: Promise<string>): Promise<string | null> =>
  answer.catch((e: unknown) => {
    if (e instanceof GitFailed && e.exit === 1) return null;
    throw e;
  });

export async function openRepository(folder: GitFolder): Promise<Repository> {
  const primary = realpathSync(folder.repo.localPath);
  let base: NodeJS.ProcessEnv;
  try {
    // Names git's folders outright and refuses a repository whose data an agent could have pointed elsewhere.
    base = withGitConfig(await refWriteGitEnvAsync(primary, ownEnv()), QUIET);
  } catch (e) {
    throw new GitRefused('failed', shown((e as Error).message));
  }
  const common = realpathSync.native(join(primary, '.git'));
  const admin = folder.kind === 'primary' ? common : await adminOf(folder, common);
  const at = (env: NodeJS.ProcessEnv) => ({ ...env, GIT_DIR: admin, GIT_WORK_TREE: folder.path });
  // Read for the folder too: the owner's own file may take in another one for it alone.
  const list = ['config', '--show-scope', '--name-only', '-z', '--list'];
  const read = await Promise.all([
    git(list, { cwd: primary, env: base }),
    git(list, { cwd: folder.path, env: at(base) }),
  ]);
  const keys: string[] = [];
  for (const fields of read.map((text) => text.split('\0')))
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [scope, key] = [fields[i]!, fields[i + 1]!];
      // `unknown` is the file that Apple's git brings along; what a project's file takes in counts as the project's.
      if (!['system', 'global', 'command', 'unknown'].includes(scope) && !PLAIN.has(named(key, '*')))
        throw new GitRefused('settings', named(key, '…').slice(0, MAX_DETAIL));
      keys.push(key);
    }
  // Those of a worktree would be an agent's, run by the next push.
  if (keys.includes('core.hookspath')) {
    const own = await ask(
      git(['config', '--local', '--type=path', '-z', '--get-all', 'core.hooksPath'], { cwd: primary, env: base }),
    );
    for (const path of (own ?? '').split('\0').filter(Boolean)) {
      const at = real(resolve(primary, path));
      if (!inside(at, real(primary)) || inWorktree(at)) throw new GitRefused('settings', 'core.hookspath');
    }
  }
  const filters = filtersOff(keys.filter((k) => k.startsWith('filter.')));
  const hooks = keys
    .filter((k) => k.startsWith('hook.'))
    .map((k) => [`${k.slice(0, k.lastIndexOf('.'))}.enabled`, 'false']);
  const env = withGitConfig(base, { 'core.hooksPath': '/dev/null', ...filters, ...Object.fromEntries(hooks) });
  const inFolder = at(env);
  return {
    folder,
    own: (args, more) => git(args, { cwd: primary, env, ...more }),
    here: (args, more) => git(args, { cwd: folder.path, env: inFolder, ...more }),
    push: (args) => git(args, { cwd: primary, env: base, ms: WRITE_MS }),
    admin,
    common,
    filters: Object.keys(filters).length > 0,
    partial: keys.some((k) => k === 'extensions.partialclone' || (k.startsWith('remote.') && k.endsWith('.promisor'))),
  };
}

/** The project's data about a worktree, found from the project: what the worktree's own `.git` file says is not asked. */
async function adminOf(folder: GitFolder, common: string): Promise<string> {
  const own = realpathSync(folder.path);
  const tree = (await worktrees(folder.repo.localPath)).find((w) => w.path === own);
  if (!tree) throw new GitRefused('gone');
  // Git's branches follow this file whatever its environment says.
  const link = join(tree.admin, 'commondir');
  if (
    !lstatSync(link).isFile() ||
    realpathSync.native(resolve(tree.admin, readFileSync(link, 'utf8').trim())) !== common
  )
    throw new GitRefused('failed');
  return tree.admin;
}

/** Entries of a folder that may not be there. */
const entries = (path: string) =>
  readdir(path, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
/** Whether a branch's file names another branch; opened without a wait and without following a link. */
function standsForAnother(path: string): boolean {
  const file = openNoLinks(path);
  try {
    const start = Buffer.alloc(4);
    return fstatSync(file).isFile() && readSync(file, start, 0, 4, 0) === 4 && start.toString() === 'ref:';
  } finally {
    closeSync(file);
  }
}

/**
 * Git writes through a link, to wherever it leads, and through a ref that stands for another one. None may be anywhere
 * in what it writes: its folders for the project and the worktree, the folders of objects, every branch and its log. A
 * branch is a plain file: git waits at a pipe for ever.
 */
async function noLinks(r: Repository): Promise<void> {
  const walk = async (path: string, deep: number): Promise<void> => {
    const folders: string[] = [];
    for (const entry of await entries(path)) {
      const at = join(path, entry.name);
      // Hooks are not written, and a link to a shared folder of them is usual.
      if (entry.isSymbolicLink() && at !== join(r.common, 'hooks'))
        throw new GitRefused('failed', `${redactOutput(entry.name)} is a link in Git's own folder.`);
      if (entry.isDirectory()) folders.push(at);
      else if (inside(at, join(r.common, 'refs')) && !entry.isFile())
        throw new GitRefused('failed', `${redactOutput(entry.name)} is no plain file in Git's own folder.`);
      else if (inside(at, join(r.common, 'refs/remotes/origin')) && entry.name !== 'HEAD')
        if (standsForAnother(at))
          throw new GitRefused('failed', `${redactOutput(entry.name)} stands for another branch in Git's own folder.`);
    }
    if (deep) for (const folder of folders) await walk(folder, deep - 1);
  };
  await walk(r.common, 0);
  await walk(join(r.common, 'objects'), 0);
  await walk(join(r.common, 'refs'), 100);
  await walk(join(r.common, 'logs'), 100);
  if (r.admin !== r.common) await walk(r.admin, 100);
}

/** Text without what an address may carry: a name and a password before its host, a path and a query after it. */
const hostsOnly = (text: string): string =>
  text
    .split('\n')
    .map((line) =>
      line
        .split(' ')
        .map((word) => {
          const start = word.indexOf('://') + 3;
          if (start < 3) return word.includes('?') ? `${word.slice(0, word.indexOf('?'))}?…` : word;
          const slash = word.indexOf('/', start);
          const cut = ['?', '#'].map((mark) => word.indexOf(mark, start)).filter((at) => at >= 0);
          const end = Math.min(word.length, ...(slash < 0 ? [] : [slash]), ...cut);
          const host = word.slice(start, end);
          return `${word.slice(0, start)}${host.slice(host.lastIndexOf('@') + 1)}/…`;
        })
        .join(' '),
    )
    .join('\n');

/** Git's words for the page: the end of them, where the reason stands, with secrets hidden. */
function shown(said: string): string {
  const lines = redactOutput(hostsOnly(said))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('hint:'));
  return lines.join('\n').slice(-MAX_DETAIL);
}

const KNOWN: [part: string, code: keyof typeof WHY][] = [
  ['Please tell me who you are', 'identity'],
  ['no email was given', 'identity'],
  ['empty ident name', 'identity'],
  ['would be overwritten', 'overwrites'],
  ['non-fast-forward', 'rejected'],
  ['[rejected]', 'rejected'],
  ['[remote rejected]', 'rejected'],
  ['Refused:', 'rejected'],
  ['failed to push some refs', 'rejected'],
  ['Authentication failed', 'sign-in'],
  ['could not read Username', 'sign-in'],
  ['could not read Password', 'sign-in'],
  ['Permission denied', 'sign-in'],
  ['Host key verification failed', 'sign-in'],
  ['Could not resolve host', 'offline'],
  ['Could not read from remote repository', 'offline'],
  ['unable to access', 'offline'],
  ['does not appear to be a git repository', 'offline'],
  ['already exists', 'exists'],
];
/** A failure of git as the page is told it. */
function refusal(e: unknown): GitRefused {
  if (e instanceof GitRefused) return e;
  if (e instanceof CompareError) return new GitRefused('failed', e.message);
  if (!(e instanceof GitFailed)) throw e;
  const code = KNOWN.find(([part]) => e.said.includes(part))?.[1] ?? 'failed';
  return new GitRefused(code, shown(e.said) || undefined);
}

/** What stands after the first `n` spaces of a line of `git status`. */
function after(line: string, n: number): string {
  let at = 0;
  for (let i = 0; i < n; i++) at = line.indexOf(' ', at) + 1;
  return line.slice(at);
}

interface Found {
  status: GitStatus;
  /** The files' real names, in the order of the list. */
  paths: string[];
  untracked: Set<string>;
}

const UNDERWAY = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'rebase-merge',
  'rebase-apply',
  'sequencer',
];

async function look(r: Repository): Promise<Found> {
  const { folder, here, own } = r;
  const { kind, id, label, repo } = folder;
  const args = ['status', '--porcelain=v2', '-z', '--branch', '--no-renames', '--untracked-files=all'];
  // Said outright: `.gitmodules` in the folder counts for more than the setting, and git would go into the submodule.
  args.push('--ignore-submodules=all');
  const text = await here(['--no-optional-locks', ...args]);
  let head: string | null = null;
  let branch: string | null = null;
  const found = new Map<string, GitFile['change']>();
  const untracked = new Set<string>();
  for (const line of text.split('\0')) {
    if (line.startsWith('# branch.oid ')) head = line.endsWith('(initial)') ? null : after(line, 2);
    else if (line.startsWith('# branch.head ')) branch = line.endsWith('(detached)') ? null : after(line, 2);
    else if (line.startsWith('1 ')) {
      const deleted = line[3] === 'D' || (line[2] === 'D' && line[3] === '.');
      found.set(after(line, 8), deleted ? 'deleted' : line[2] === 'A' ? 'new' : 'changed');
    } else if (line.startsWith('u ')) found.set(after(line, 10), 'conflict');
    else if (line.startsWith('? ')) {
      const path = after(line, 1);
      untracked.add(path);
      // Deleted for the next commit, and there again.
      found.set(path, found.has(path) ? 'changed' : 'new');
    }
  }
  const paths = [...found.keys()];
  const listed = paths.slice(0, MAX_GIT_FILES);
  const filtered = await filteredAmong(r, listed.filter(plainName));
  const files = listed.map((path): GitFile => {
    const kept = !plainName(path)
      ? 'name'
      : path.endsWith('/')
        ? 'repository'
        : filtered.has(path)
          ? 'filter'
          : undefined;
    return {
      name: redactOutput(path),
      change: found.get(path)!,
      ...(closedByName(path) && { keys: true as const }),
      ...(kept && { kept }),
    };
  });
  const submodules = kind === 'worktree' && hasSubmodule(await here(['ls-files', '--stage', '-z']));
  const mains = await mainBranches(r);
  const at = (ref: string) => ask(own(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]));
  const apart = async (ref: string) => {
    const there = head && (await at(ref))?.trim();
    if (!there) return null;
    const [ahead, behind] = (await own(['rev-list', '--left-right', '--count', `${head}...${there}`])).split('\t');
    return { ahead: Number(ahead), behind: Number(behind) };
  };
  const fromMain = await apart(`refs/remotes/origin/${repo.defaultBranch}`);
  return {
    paths: listed,
    untracked,
    status: {
      place: { id, label, kind },
      branch,
      head,
      main: repo.defaultBranch,
      ...(branch && isMain(branch, mains) && { onMain: true as const }),
      ...(submodules && { submodules: true as const }),
      ...((UNDERWAY.some((name) => existsSync(join(r.admin, name))) || [...found.values()].includes('conflict')) && {
        underway: true as const,
      }),
      list: createHash('sha256').update(text).digest('hex'),
      files,
      total: paths.length,
      remote: branch ? await apart(`refs/remotes/origin/${branch}`) : null,
      beyondMain: fromMain?.ahead ?? null,
      branches: kind === 'worktree' ? await freeBranches(r, mains) : [],
    },
  };
}

/** Whether a list of `git ls-files --stage` or `git ls-tree` has a commit among its files: a submodule. */
const hasSubmodule = (list: string): boolean => list.split('\0').some((line) => line.startsWith('160000 '));

/** Git gives a name that is not UTF-8 in part, so it could not be found again. */
const plainName = (path: string): boolean => !path.includes('\uFFFD');

/** Of these files, those a filter keeps; with `tree`, as that commit's attributes say. */
async function filteredAmong(r: Repository, paths: readonly string[], tree?: string): Promise<Set<string>> {
  if (!r.filters || !paths.length) return new Set();
  const args = ['check-attr', '-z', '--stdin', ...(tree ? [`--source=${tree}`] : []), 'filter'];
  const fields = (await r.here(args, { input: `${paths.join('\0')}\0` })).split('\0');
  const kept = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3)
    if (!['unspecified', 'unset'].includes(fields[i + 2]!)) kept.add(fields[i]!);
  return kept;
}
/**
 * A checkout with a filter off would write what the filter should have replaced, and one in a partial clone leaves out
 * what was never fetched and still says that all went well.
 */
async function canWrite(r: Repository, commit: string, where: 'here' | 'new folder' = 'here'): Promise<void> {
  if (r.partial) throw new GitRefused('partial');
  const list = await r.own(['ls-tree', '-r', '-z', commit]);
  // A repository may stand in its place already; in a new folder there is only an empty one.
  if (where === 'here' && hasSubmodule(list)) throw new GitRefused('submodules');
  if (!r.filters) return;
  const names = list.split('\0').flatMap((line) => (line ? [line.slice(line.indexOf('\t') + 1)] : []));
  if ((await filteredAmong(r, names, commit)).size) throw new GitRefused('filter');
}

/** The branches nothing is committed on or pushed to here: the configured one, and what the origin calls its main one. */
async function mainBranches({ own, folder }: Repository): Promise<string[]> {
  const head = (await ask(own(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])))?.trim();
  const named = head?.startsWith('refs/remotes/origin/') ? [head.slice('refs/remotes/origin/'.length)] : [];
  const main = `refs/heads/${folder.repo.defaultBranch}`;
  const real = (await ask(own(['symbolic-ref', '--quiet', main])))?.trim();
  return [folder.repo.defaultBranch, ...named, ...(real?.startsWith('refs/heads/') ? [real.slice(11)] : [])];
}
/** The disks here do not tell capitals apart, so `Main` would be the same branch. */
const isMain = (branch: string, mains: readonly string[]): boolean =>
  mains.some((m) => m.toLowerCase() === branch.toLowerCase());

/** The branches no worktree has, main and those of coding jobs that still have theirs left out. */
async function freeBranches(r: Repository, mains: readonly string[]): Promise<string[]> {
  const format = '--format=%(refname:lstrip=2)%00%(worktreepath)%00%(symref)';
  const lines = await r.own(['for-each-ref', format, '--sort=-committerdate', `--count=${MAX_BRANCHES}`, 'refs/heads']);
  return lines.split('\n').flatMap((line) => {
    const [name, taken, other] = line.split('\0');
    // One that only stands for another branch would move that one.
    if (!name || taken || other || !BRANCH.test(name) || isMain(name, mains) || redactOutput(name) !== name) return [];
    // A job's worktree is on no branch while it works, so git calls the branch free.
    const job =
      name.startsWith('coding/') && existsSync(join(r.common, 'worktrees', `job-${name.slice('coding/'.length)}`));
    return job ? [] : [name];
  });
}

/** Asks the origin for all its branches; only what is kept here of the origin changes. */
async function fetchOrigin(r: Repository): Promise<void> {
  const urls = await origin(r, 'fetch');
  if (!urls.length) throw new GitRefused('no-origin');
  await r.own(
    ['fetch', '--quiet', '--no-write-fetch-head', '--refmap=', 'origin', '+refs/heads/*:refs/remotes/origin/*'],
    { ms: FETCH_MS },
  );
}
/** The origin's addresses, as git reads them in the end. */
async function origin(r: Repository, way: 'fetch' | 'push'): Promise<string[]> {
  const args = ['remote', 'get-url', ...(way === 'push' ? ['--push'] : []), '--all', 'origin'];
  const urls = (await r.own(args).catch(() => '')).split('\n').filter(Boolean);
  if (!urls.every(knownAddress)) throw new GitRefused('address');
  // A repository in a worktree is an agent's, and git runs what that one's own hooks say.
  for (const url of urls) {
    let at: string | undefined;
    try {
      at = localFolder(url, r.folder.repo.localPath);
    } catch {
      throw new GitRefused('address');
    }
    // The forms git tries, one after the other.
    if (at !== undefined && ['', '/.git', '.git', '.git/.git'].some((end) => inWorktree(real(at + end))))
      throw new GitRefused('address');
  }
  return urls;
}

/** One change at a time in a project: a second one is refused, not queued. */
const working = new Set<string>();
async function alone<T>(folder: GitFolder, work: () => Promise<T>): Promise<T> {
  const key = resolve(folder.repo.localPath);
  if (working.has(key)) throw new GitRefused('busy');
  working.add(key);
  try {
    return await work();
  } catch (e) {
    throw refusal(e);
  } finally {
    working.delete(key);
  }
}
function allowed(action: Parameters<typeof whyNot>[0], found: Found): void {
  const why = whyNot(action, found.status);
  if (why) throw new GitRefused(why);
}

export async function gitStatus(folder: GitFolder): Promise<GitStatus> {
  try {
    return (await look(await openRepository(folder))).status;
  } catch (e) {
    throw refusal(e);
  }
}

export const gitFetch = (folder: GitFolder): Promise<GitStatus> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    await noLinks(r);
    await fetchOrigin(r);
    return (await look(r)).status;
  });

/** Each said outright, since settings of the owner or of the branch may add their opposite. */
const FORWARD = [
  'merge',
  '--ff-only',
  '--no-squash',
  '--no-autostash',
  '--no-verify-signatures',
  '--no-stat',
  '--quiet',
];
/** Fetches, then moves the branch forward to the origin's; never a merge. */
export const gitPull = (folder: GitFolder): Promise<GitStatus> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    const before = whyNot('pull', (await look(r)).status);
    // What only the fetch can tell is asked after it.
    if (before && before !== 'no-remote' && before !== 'diverged') throw new GitRefused(before);
    await noLinks(r);
    await fetchOrigin(r);
    const found = await look(r);
    allowed('pull', found);
    const { branch, remote } = found.status;
    if (!remote!.behind) return found.status;
    const to = (
      await r.own(['rev-parse', '--verify', '--end-of-options', `refs/remotes/origin/${branch}^{commit}`])
    ).trim();
    await canWrite(r, to);
    await noLinks(r);
    await r.here([...FORWARD, to], { ms: WRITE_MS });
    return (await look(r)).status;
  });

/** Pushes the branch as the page saw it: `head` is the commit that stood there. */
export const gitPush = (folder: GitFolder, head: string): Promise<GitStatus> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    const found = await look(r);
    allowed('push', found);
    const { branch, head: now } = found.status;
    if (!now || now !== head) throw new GitRefused('stale');
    if (!BRANCH.test(branch!)) throw new GitRefused('name');
    if (!(await origin(r, 'push')).length) throw new GitRefused('no-origin');
    await noLinks(r);
    // No `+` and no force: the origin refuses what is not a step forward.
    await r.push(['push', '--quiet', 'origin', `${now}:refs/heads/${branch}`]);
    return (await look(r)).status;
  });

/** Commits the chosen files, whole, as they are now; what else was prepared for a commit stays prepared. */
export const gitCommit = (
  folder: GitFolder,
  { list, files, message }: { list: string; files: readonly number[]; message: string },
): Promise<GitStatus> =>
  alone(folder, async () => {
    if (!message.trim() || message.length > MAX_MESSAGE) throw new GitRefused('message');
    const r = await openRepository(folder);
    const found = await look(r);
    if (found.status.list !== list) throw new GitRefused('stale');
    allowed('commit', found);
    const chosen = [...new Set(files)];
    if (!chosen.length || chosen.some((n) => !found.paths[n] || found.status.files[n]!.kept))
      throw new GitRefused('asked');
    await noLinks(r);
    const paths = chosen.map((n) => found.paths[n]!);
    const fresh = paths.filter((path) => found.untracked.has(path));
    const from = ['--pathspec-from-file=-', '--pathspec-file-nul'];
    if (fresh.length) await r.here(['add', '--all', ...from], { input: `${fresh.join('\0')}\0` });
    await r.here(
      ['commit', '--quiet', '--only', '--no-verify', '--cleanup=whitespace', `--message=${message}`, ...from],
      {
        ms: WRITE_MS,
        input: `${paths.join('\0')}\0`,
      },
    );
    return (await look(r)).status;
  });

export const gitSwitch = (folder: GitFolder, branch: string): Promise<GitStatus> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    const found = await look(r);
    allowed('switch', found);
    if (!found.status.branches.includes(branch)) throw new GitRefused('gone');
    await canWrite(r, `refs/heads/${branch}`);
    await noLinks(r);
    await r.here(['switch', '--quiet', '--no-guess', branch], { ms: WRITE_MS });
    return (await look(r)).status;
  });

/** A name for a new branch: plain letters, none that is main, a coding job's or there already. */
async function newName(r: Repository, name: string): Promise<void> {
  if (name.length > MAX_BRANCH || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)) throw new GitRefused('name');
  if (/^(?:head$|coding\/)/i.test(name) || isMain(name, await mainBranches(r))) throw new GitRefused('name');
  await r.own(['check-ref-format', '--branch', name]).catch(() => {
    throw new GitRefused('name');
  });
  if (await ask(r.own(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]))) throw new GitRefused('exists');
}

/** A new branch from where the worktree stands, with the changes that are not committed yet. */
export const gitBranch = (folder: GitFolder, name: string): Promise<GitStatus> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    allowed('branch', await look(r));
    await newName(r, name);
    await noLinks(r);
    await r.here(['switch', '--quiet', '--no-guess', '--no-track', '--create', name]);
    return (await look(r)).status;
  });

/** A new worktree with a new branch from the origin's main one, just fetched; answers its place's id. */
export const gitWorktree = (folder: GitFolder, name: string): Promise<{ place: string }> =>
  alone(folder, async () => {
    const r = await openRepository(folder);
    await newName(r, name);
    const own = name.replaceAll('/', '-');
    // `job-` is what NERV calls the worktrees of coding jobs.
    if (own.startsWith('job-') || own.length > MAX_BRANCH) throw new GitRefused('name');
    const { repo } = folder;
    const primary = realpathSync(repo.localPath);
    const home = join(dirname(primary), `${basename(primary)}.worktrees`);
    mkdirSync(home, { recursive: true });
    const path = join(realpathSync(home), own);
    if (lstatSync(path, { throwIfNoEntry: false })) throw new GitRefused('exists');
    if (path.startsWith(primary + sep)) throw new GitRefused('failed');
    await noLinks(r);
    await fetchOrigin(r);
    const start = `refs/remotes/origin/${repo.defaultBranch}`;
    const from = (await ask(r.own(['rev-parse', '--verify', '--quiet', `${start}^{commit}`])))?.trim();
    if (!from) throw new GitRefused('no-remote');
    await canWrite(r, from, 'new folder');
    await r.own(['worktree', 'add', '--quiet', '--no-track', '-b', name, path, from], { ms: WRITE_MS });
    return { place: `${repo.id}/${own}` };
  });
