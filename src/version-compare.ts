import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, read, type Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { deflate } from 'node:zlib';
import { redactOutput } from './coding-job-output.ts';
import {
  emptyTree,
  gitCommandEnv,
  openNoLinks,
  repositoryGitEnvAsync,
  withGitConfig,
  type AllowedCodingRepo,
} from './coding-job.ts';
import { closedByName } from './file-names.ts';
import { MAX_TEXT, readFileTexts, turnedTo, type ChangedFile, type FileText, type RunGit } from './file-texts.ts';

/**
 * F-174-T32: what differs between two versions of a project, each a branch, a commit or a worktree with its changes not
 * committed yet. Read-only: no fetch, no checkout, no index, ref, object or file of the project is written. A worktree's
 * files are read here, not by git, and become a tree in an object folder of this comparison's own, removed at its end;
 * git then compares two trees, and runs no command, filter, hook or attribute of the repository.
 */

export const MAX_COMPARE_FILES = 500;
/** What git may take in one comparison. */
const COMPARE_TIMEOUT_MS = 10_000;
/** What finding and reading the changed files of its worktrees may take, beside git's own limit. */
const COMPARE_READ_MS = 10_000;
/** A larger file is not counted, nor read from a worktree. */
const MAX_COUNTED = 4 * 1024 * 1024;
/** What one worktree's changed files may come to; past it a file is listed as not read. */
const MAX_WORKTREE_BYTES = 64 * 1024 * 1024;
const MAX_WORKTREE_FILES = 5000;
const MAX_INDEX = 64 * 1024 * 1024;
const MAX_GIT_OUTPUT = 16 * 1024 * 1024;
const MAX_BRANCHES = 1000;
/** A longer name is given in part: a commit can hold one of any length. */
const MAX_NAME = 1000;
/** In bytes, the longest path a system opens. Linux and Windows also limit what one argument of git can hold. */
const MAX_PATH = 4096;
/** More than any project has, of what each comparison goes through. */
const MAX_FILTERS = 1000;
const MAX_WORKTREES = 1000;
const MAX_RUNNING = 2;

export type CompareWay = 'everything' | 'since-split';
export interface CompareRequest {
  /** `main` (the default branch as last fetched from the origin), `branch:<name>`, `commit:<number>`, `worktree:<name>` or `checkout`. */
  from: string;
  to: string;
  way: CompareWay;
}
export interface CompareSide {
  side: string;
  /** The branch that git resolved, `origin/main` for `main`; `main` itself when none was fetched. */
  ref?: string;
  /** When this version of `origin/main` arrived here; no fetch is made. */
  seenAt?: string;
  /** The commit compared, or the one a worktree's changes are on; null in a worktree without a commit. */
  commit: string | null;
  /** The side is a worktree, read as it is on disk. */
  uncommitted: boolean;
}
/** Why a file's text is not compared. `filter`: Git LFS or another filter keeps it, a program NERV does not run. */
type Missing =
  | NonNullable<ChangedFile['missing']>
  | 'link'
  | 'filter'
  /** Past a limit of the reading of a worktree. */
  | 'unread'
  /** Another repository within this one. */
  | 'repository'
  /** Changed on disk, in a worktree whose git was told not to look at it (assume-unchanged, skip-worktree). */
  | 'assumed'
  /** NERV could not read it, or a link came in its path. */
  | 'unreadable'
  /** By its name it can hold a key or a password: the Files window does not open it either (F-174-T13). */
  | 'keys';
/** A file as in a job's changes (F-216-T04), with what only a comparison finds. */
export interface ComparedFile extends Omit<ChangedFile, 'missing' | 'hides'> {
  missing?: Missing;
  /** Its lines end differently (LF, or CR and LF); that is not counted. With no line counted, nothing else differs. */
  lineEndings?: true;
  /** A new file of a worktree that git does not know yet; these come after the others. */
  untracked?: true;
}
export interface VersionComparison {
  repo: string;
  from: CompareSide;
  to: CompareSide;
  /** The way used: `everything` also when `since-split` was asked and `common` is null. */
  way: CompareWay;
  common: string | null;
  /** Names this list, so that one of its files is asked for by its place and never by a name. */
  list: string;
  files: ComparedFile[];
  /** How many files differ, and the lines of all of them, listed or not. */
  total: number;
  added: number;
  removed: number;
  /** How many of all of them the reading of worktrees did not reach, so their lines are not counted. */
  unread: number;
  /** How many files are listed at most, the seconds git and the reading of worktrees may take, and one text's bytes. */
  limits: { files: number; gitSeconds: number; readSeconds: number; textBytes: number };
}
/** One file of a list, and its text on each side with secrets hidden, or why there is none. */
export interface FileComparison {
  file: ComparedFile;
  before: FileText | { missing: Missing; size?: number };
  after: FileText | { missing: Missing; size?: number };
}
export interface CompareSides {
  repo: string;
  defaultBranch: string;
  /** Newest first. */
  branches: string[];
  worktrees: { name: string; branch: string | null }[];
  /** How many branches and worktrees are left out because of their name: it holds a secret value or a sign NERV does not take. */
  hidden: number;
}

export class CompareError extends Error {
  readonly status: 400 | 404 | 409 | 503 | 504;
  constructor(status: CompareError['status'], message: string) {
    super(message);
    this.status = status;
  }
}

/** No range, reflog, option or path: `refs/heads/` goes before it, and git still resolves it to a commit. */
export const BRANCH = /^(?![-./])(?!.*(?:\.\.|\/\/|@\{))[\p{L}\p{N}._/+@#=,%!-]{1,200}$/u;
const COMMIT = /^[0-9a-f]{7,64}$/;
const WORKTREE = /^(?!\.)[\p{L}\p{N}._+@#=-]{1,120}$/u;

type Side = { kind: 'main' } | { kind: 'branch' | 'commit' | 'worktree'; name: string } | { kind: 'checkout' };

function parseSide(side: string): Side {
  if (side === 'main') return { kind: 'main' };
  if (side === 'checkout') return { kind: 'checkout' };
  const [, kind, name] = /^(branch|commit|worktree):([^]*)$/.exec(side) ?? [];
  const rule = { branch: BRANCH, commit: COMMIT, worktree: WORKTREE }[kind as 'branch'];
  if (!rule?.test(name!))
    throw new CompareError(400, 'A side is main, checkout, branch:<name>, commit:<number> or worktree:<name>.');
  return { kind: kind as 'branch', name: name! };
}

interface Run {
  bytes: RunGit;
  git: (args: string[], input?: string | Buffer) => Promise<string>;
  /** Git's exit code 1 is an answer ("none"), not a failure. */
  ask: (args: string[]) => Promise<string | null>;
  with: (env: NodeJS.ProcessEnv, budget?: Budget, maxOutput?: number) => Run;
  env: NodeJS.ProcessEnv;
}

const execFileAsync = promisify(execFile);

/** What is left of a comparison's time, in ms. */
interface Budget {
  total: number;
  left: number;
}
const tooSlow = ({ total }: Budget) =>
  new CompareError(504, `The comparison did not finish within ${total / 1000} s; NERV stopped it.`);

/** Git's calls run one after another, each within what the ones before it left. */
function runner(cwd: string, env: NodeJS.ProcessEnv, budget: Budget, maxOutput = MAX_GIT_OUTPUT): Run {
  const bytes = async (args: string[], input: string | Buffer = '') => {
    if (budget.left <= 0) throw tooSlow(budget);
    const start = performance.now();
    const child = execFileAsync('git', ['--no-pager', ...args], {
      cwd,
      env,
      timeout: Math.ceil(budget.left),
      killSignal: 'SIGKILL',
      encoding: 'buffer',
      maxBuffer: maxOutput,
    });
    child.child.stdin!.on('error', () => {}); // git ended before it read all of it; its exit says why
    child.child.stdin!.end(input);
    try {
      return (await child).stdout;
    } catch (e) {
      if (performance.now() - start >= budget.left) throw tooSlow(budget);
      throw e;
    } finally {
      budget.left -= performance.now() - start;
    }
  };
  const git = async (args: string[], input?: string | Buffer) => (await bytes(args, input)).toString('utf8');
  return {
    env,
    bytes,
    git,
    ask: (args) =>
      git(args).catch((e: { code?: unknown }) => {
        if (e.code === 1) return null;
        throw e;
      }),
    with: (more, own = budget, max = maxOutput) => runner(cwd, more, own, max),
  };
}

/** Settings that switch off every filter among these names of settings (`filter.<name>.clean` and the like). */
export function filtersOff(names: readonly string[]): Record<string, string> {
  const filters = new Set(names.flatMap((n) => (n ? [n.slice(0, n.lastIndexOf('.'))] : [])));
  if (filters.size > MAX_FILTERS) throw new CompareError(409, 'This project has too many filters to compare.');
  const off = [...filters].flatMap((f) => [
    [`${f}.clean`, ''],
    [`${f}.smudge`, ''],
    [`${f}.process`, ''],
    [`${f}.required`, 'false'],
  ]);
  return Object.fromEntries(off) as Record<string, string>;
}

/** Git about this repository with nothing of its own running, and without another machine (a missing object is an error). */
async function openRepository(repoPath: string, budget: Budget): Promise<{ run: Run; algorithm: string }> {
  // The owner's own git settings hold, such as the files ignored everywhere; nothing that points git elsewhere does.
  const own = Object.fromEntries(Object.entries(gitCommandEnv()).filter(([name]) => !/^GIT_/i.test(name)));
  const base = withGitConfig(await repositoryGitEnvAsync(repoPath, own), {
    'core.hooksPath': '/dev/null',
    // Git for Windows looks at no path over 260 characters unless told to.
    'core.longpaths': 'true',
    'core.untrackedCache': 'false',
    // A split index would have its shared part written in the project.
    'core.splitIndex': 'false',
    'core.attributesFile': '/dev/null',
    'core.bigFileThreshold': String(MAX_COUNTED),
    'diff.suppressBlankEmpty': 'false',
    'log.showSignature': 'false',
    'protocol.allow': 'never',
    'protocol.ext.allow': 'never',
  });
  const env = {
    ...base,
    LC_ALL: 'C',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_GRAFT_FILE: '/dev/null',
    GIT_LITERAL_PATHSPECS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
  };
  const first = runner(repoPath, env, budget);
  const algorithm = (await first.git(['rev-parse', '--show-object-format'])).trim();
  // Attributes come from an empty tree, so no `.gitattributes` names a filter; `info/attributes` still could.
  const names = (await first.ask(['config', '--name-only', '-z', '--get-regexp', '^filter\\.'])) ?? '';
  return {
    algorithm,
    run: first.with({ ...withGitConfig(env, filtersOff(names.split('\0'))), GIT_ATTR_SOURCE: emptyTree(algorithm) }),
  };
}

/** An open plain file, by its real path with no link followed anywhere in it (`openNoLinks`); its caller closes it. */
function openPlain(path: string): { fd: number; stat: Stats } {
  const fd = openNoLinks(path);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${basename(path)} is no plain file.`);
    return { fd, stat };
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

/** Never past the size checked on the open file, even if it grows meanwhile. */
async function readOpen({ fd, stat }: { fd: number; stat: Stats }): Promise<Buffer> {
  const data = Buffer.alloc(stat.size);
  let done = 0;
  for (let n = -1; n !== 0 && done < data.length; done += n)
    n = (await promisify(read)(fd, data, done, data.length - done, null)).bytesRead;
  return data.subarray(0, done);
}

/** A small file of a Git folder. */
async function readPlain(path: string, max: number): Promise<{ data: Buffer; stat: Stats }> {
  const file = openPlain(path);
  try {
    if (file.stat.size > max) throw new Error(`${basename(path)} is over ${max} bytes.`);
    return { data: await readOpen(file), stat: file.stat };
  } finally {
    closeSync(file.fd);
  }
}

export interface Worktree {
  name: string;
  path: string;
  admin: string;
  /** What its HEAD file says: a branch, or a commit. */
  head: { branch: string } | { commit: string } | null;
}

async function worktreeAt(name: string, path: string, admin: string): Promise<Worktree> {
  const text = (await readPlain(join(admin, 'HEAD'), 4096)).data.toString('utf8').trim();
  const branch = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1];
  const head = branch && BRANCH.test(branch) ? { branch } : COMMIT.test(text) ? { commit: text } : null;
  return { name, path, admin, head };
}

/** The project's own checkout. */
export const checkoutOf = async (repoPath: string): Promise<Worktree> =>
  worktreeAt('checkout', await realpath(repoPath), await realpath(join(repoPath, '.git')));

/**
 * The project's worktrees in its own worktree folders. A coding job can write the entries of the shared Git folder, so
 * an entry that points anywhere else, or at a link, is none of them.
 */
export async function worktrees(repoPath: string): Promise<Worktree[]> {
  const repo = resolve(repoPath);
  const homes: string[] = [];
  for (const home of [join(dirname(repo), `${basename(repo)}.worktrees`), join(repo, '.claude', 'worktrees')])
    await realpath(home).then(
      (real) => homes.push(real),
      () => undefined,
    );
  const admins = join(await realpath(join(repo, '.git')), 'worktrees');
  const found: Worktree[] = [];
  const names = await readdir(admins).catch(() => []);
  if (names.length > MAX_WORKTREES) throw new CompareError(409, 'This project has too many worktrees to compare.');
  for (const name of names.sort()) {
    if (!WORKTREE.test(name)) continue;
    const admin = join(admins, name);
    try {
      if (!(await lstat(admin)).isDirectory()) continue;
      const path = dirname((await readPlain(join(admin, 'gitdir'), 4096)).data.toString('utf8').trim());
      const real = await realpath(path);
      const inside = homes.some((home) => {
        const rel = relative(home, real);
        return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
      });
      if (inside && (await lstat(join(real, '.git'))).isFile()) found.push(await worktreeAt(name, real, admin));
    } catch {
      // Gone, or not readable as a worktree: not one to compare.
    }
  }
  return found;
}

async function commitOf(run: Run, name: string): Promise<string | null> {
  return (await run.ask(['rev-parse', '--verify', '--quiet', `${name}^{commit}`]))?.trim() || null;
}

interface Resolved {
  side: CompareSide;
  /** What git compares: a commit, or the tree made of a worktree. */
  tree: string;
  notRead: NotRead[];
  untracked: string[];
  /** Of these paths, the ones a filter keeps, as this worktree's attributes say. */
  filtered: (paths: readonly string[]) => Promise<Set<string>>;
}
interface NotRead {
  path: string;
  tracked: boolean;
  why: Missing;
  size?: number;
}

async function resolveSide(repo: AllowedCodingRepo, asked: string, state: Comparison): Promise<Resolved> {
  const side = parseSide(asked);
  const [run, nothing] = [state.run, emptyTree(state.algorithm)];
  const none = { notRead: [], untracked: [], filtered: async () => new Set<string>() };
  if (side.kind === 'main') {
    const origin = `refs/remotes/origin/${repo.defaultBranch}`;
    const fetched = await commitOf(run, origin);
    const commit = fetched ?? (await commitOf(run, `refs/heads/${repo.defaultBranch}`));
    if (!commit) throw new CompareError(404, `This project has no branch ${repo.defaultBranch}.`);
    const moved = fetched && (await run.ask(['log', '-g', '-1', '--date=unix', '--format=%gd', origin, '--']));
    const at = moved && /@\{(\d{1,11})\}/.exec(moved)?.[1];
    return {
      side: {
        side: asked,
        ref: fetched ? `origin/${repo.defaultBranch}` : repo.defaultBranch,
        ...(at ? { seenAt: new Date(Number(at) * 1000).toISOString() } : {}),
        commit,
        uncommitted: false,
      },
      tree: commit,
      ...none,
    };
  }
  const known = { side: asked, commit: null, uncommitted: false };
  if (asked === `commit:${nothing}`) return { side: known, tree: nothing, ...none };
  if (side.kind === 'branch' || side.kind === 'commit') {
    const commit =
      side.kind === 'branch'
        ? ((await commitOf(run, `refs/heads/${side.name}`)) ?? (await commitOf(run, `refs/remotes/${side.name}`)))
        : await commitOf(run, side.name);
    // A branch can have a name like a commit's number, and git takes the branch.
    if (!commit || (side.kind === 'commit' && !commit.startsWith(side.name)))
      throw new CompareError(404, `This project has no ${side.kind} ${side.name}.`);
    return { side: { ...known, ...(side.kind === 'branch' && { ref: side.name }), commit }, tree: commit, ...none };
  }
  const tree =
    side.kind === 'checkout'
      ? await checkoutOf(repo.localPath)
      : (await worktrees(repo.localPath)).find((w) => w.name === side.name);
  if (!tree) throw new CompareError(404, 'This project has no worktree with that name.');
  const commit =
    tree.head && (await commitOf(run, 'branch' in tree.head ? `refs/heads/${tree.head.branch}` : tree.head.commit));
  return { side: { side: asked, commit, uncommitted: true }, ...(await worktreeTree(tree, state)) };
}

interface Comparison {
  run: Run;
  algorithm: string;
  /** This comparison's own folder: the objects made of worktrees, and copies of their indexes. */
  scratch: string;
  /** What git may still take, and what the worktrees may. */
  budget: Budget;
  reading: Budget;
  now: () => number;
}

/** Git gave it in another encoding than UTF-8, so it cannot be found again, or it is longer than a path can be. */
const unusable = (path: string) => path.includes('\uFFFD') || Buffer.byteLength(path) > MAX_PATH;

const inTree = (path: string) =>
  !isAbsolute(path) && path.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part));

/** The worktree as it is on disk, ignored files left out, as a tree in the comparison's own object folder. */
async function worktreeTree(tree: Worktree, state: Comparison): Promise<Omit<Resolved, 'side'>> {
  const { algorithm, scratch } = state;
  const own = await mkdtemp(join(scratch, 'index-'));
  const env: NodeJS.ProcessEnv = { ...state.run.env, GIT_WORK_TREE: tree.path, GIT_INDEX_FILE: join(own, 'index') };
  const run = state.run.with(env, state.reading);
  const { marked, touched } = await makeIndex(tree, own, run, algorithm);
  const changed = [...(await changedFiles(tree, run)), ...touched];
  const untracked = (await run.git(['-C', tree.path, 'ls-files', '-z', '--others', '--exclude-standard'])).split('\0');
  // Which files a filter keeps is asked with the repository's own attributes; asking runs none.
  const { GIT_ATTR_SOURCE: _, ...attributes } = env;
  const filtered = async (paths: readonly string[], budget = state.budget) => {
    const asked = paths.filter((path) => path && !unusable(path) && inTree(path));
    if (!asked.length) return new Set<string>();
    const out = await run
      .with(attributes, budget)
      .git(['-C', tree.path, 'check-attr', '-z', '--stdin', 'filter'], asked.join('\0') + '\0');
    const fields = out.split('\0');
    const found = new Set<string>();
    for (let i = 0; i + 2 < fields.length; i += 3)
      if (!['unspecified', 'unset'].includes(fields[i + 2]!)) found.add(fields[i]!);
    return found;
  };
  const kept = await filtered([...changed, ...untracked], state.reading);
  const readUntil = state.now() + state.reading.left;
  const notRead: NotRead[] = [];
  const removed: string[] = [];
  const entries: string[] = [];
  const folders = new Map<string, Promise<boolean>>([['.', Promise.resolve(true)]]);
  /** Every folder down to this one is a folder, none a link. */
  const plainFolder = (dir: string): Promise<boolean> => {
    let known = folders.get(dir);
    if (!known) {
      known = plainFolder(dirname(dir)).then(
        async (above) => above && (await lstat(join(tree.path, dir)).catch(() => undefined))?.isDirectory() === true,
      );
      folders.set(dir, known);
    }
    return known;
  };
  let bytes = 0;
  const seen = new Set<string>();
  for (const [paths, tracked] of [
    [changed, true],
    [untracked, false],
  ] as const)
    for (const path of paths) {
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const skip = (why: Missing, size?: number) => notRead.push({ path, tracked, why, size });
      if (path.endsWith('/')) {
        skip('repository');
        continue;
      }
      if (unusable(path)) {
        skip('name');
        continue;
      }
      if (!inTree(path)) throw new CompareError(409, 'This worktree’s index names a file outside it.');
      if (state.now() >= readUntil) {
        skip('unread');
        continue;
      }
      const full = join(tree.path, path);
      const stat = (await plainFolder(dirname(path))) ? await lstat(full).catch(() => undefined) : undefined;
      const mark = marked.has(path);
      if (!stat || !(stat.isFile() || stat.isSymbolicLink())) {
        if (mark) skip('assumed');
        else if (tracked) removed.push(path);
        continue;
      }
      // Its folder can have become a link since: from here on only the open file counts.
      let file: ReturnType<typeof openPlain> | undefined;
      try {
        if (!stat.isSymbolicLink()) file = openPlain(full);
        const { size, mode } = file?.stat ?? stat;
        const limit = bytes + size > MAX_WORKTREE_BYTES || entries.length >= MAX_WORKTREE_FILES;
        const why = mark ? 'assumed' : kept.has(path) ? 'filter' : size > MAX_COUNTED ? 'large' : limit && 'unread';
        if (why) {
          skip(why, size);
          continue;
        }
        const data = file ? await readOpen(file) : Buffer.from(await readlink(full));
        bytes += data.length;
        const kind = !file ? '120000' : mode & 0o100 ? '100755' : '100644';
        entries.push(`${kind} ${await writeBlob(data, algorithm, run.env.GIT_OBJECT_DIRECTORY!)}\t${path}\0`);
      } catch {
        skip('unreadable');
      } finally {
        if (file) closeSync(file.fd);
      }
    }
  state.reading.left = readUntil - state.now();
  const none = '0'.repeat(emptyTree(algorithm).length);
  const input = [...removed.map((path) => `0 ${none}\t${path}\0`), ...entries].join('');
  // Without the project's objects: git renews the time of one that it would write again.
  const { GIT_ALTERNATE_OBJECT_DIRECTORIES: _objects, ...alone } = env;
  const writing = state.run.with(alone);
  await writing.git(['update-index', '-z', '--index-info'], input);
  const made = (await writing.git(['write-tree', '--missing-ok', '--ignore-cache-tree'])).trim();
  return { tree: made, notRead, untracked: untracked.filter(Boolean), filtered };
}

/** `link`, as the four bytes that name this part. */
const LINK = 0x6c696e6b;

/**
 * The file with the shared part of an index split in two, by the number in the index's own `link` part, which stands
 * after its entries. A job can write any index, so each entry and part is passed once, by its length; one that is not
 * as git writes it has no such file, and git refuses it after.
 */
function sharedPart(index: Buffer, algorithm: string): string | undefined {
  const hash = emptyTree(algorithm).length / 2;
  const end = index.length - hash;
  if (end < 12) return undefined;
  const version = index.readUInt32BE(4);
  let at = 12;
  for (let left = index.readUInt32BE(8); left > 0; left--) {
    const start = at;
    at += 40 + hash; // times, numbers and mode, then the object
    if (at + 2 > end) return undefined;
    const flags = index.readUInt16BE(at);
    at += version > 2 && flags & 0x4000 ? 4 : 2;
    // Version 4 has a number before the name: how much of the name before it goes away.
    if (version === 4) while (index[at++]! & 0x80);
    const length = flags & 0xfff;
    at = version === 4 || length === 0xfff ? index.indexOf(0, at) : at + length;
    if (at < start) return undefined;
    // Before it, one to eight zeros fill an entry up to a multiple of eight bytes.
    at = version === 4 ? at + 1 : start + ((at - start + 8) & ~7);
  }
  while (at + 8 + hash <= end) {
    if (index.readUInt32BE(at) === LINK) {
      const number = index.toString('hex', at + 8, at + 8 + hash);
      return /^0+$/.test(number) ? undefined : `sharedindex.${number}`;
    }
    at += 8 + index.readUInt32BE(at + 4);
  }
  return undefined;
}

const changedFiles = async (tree: Worktree, run: Run) =>
  (
    await run.git(['-C', tree.path, 'diff-files', '--name-only', '-z', '--no-ext-diff', '--ignore-submodules=all'])
  ).split('\0');

/**
 * An index of this comparison's own, with the names and objects of the worktree's. A job can write any index, so its
 * times and marks are not taken over: git reads each file on the disk to say whether it changed. Given back: the files
 * the worktree's index told git not to look at, and those that changed by its times, as git calls a file with only other
 * line endings unchanged once it has read it.
 */
async function makeIndex(
  tree: Worktree,
  own: string,
  run: Run,
  algorithm: string,
): Promise<{ marked: Set<string>; touched: string[] }> {
  const marked = new Set<string>();
  let data: Buffer;
  try {
    ({ data } = await readPlain(join(tree.admin, 'index'), MAX_INDEX));
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return { marked, touched: [] };
    throw e;
  }
  const theirs = run.with({ ...run.env, GIT_INDEX_FILE: join(own, 'theirs') }, undefined, 2 * MAX_INDEX);
  await writeFile(join(own, 'theirs'), data);
  const shared = sharedPart(data, algorithm);
  if (shared) await joinIndex(join(tree.admin, shared), own, theirs);
  // By its bytes, as a name can be in any encoding: a letter for the mark, then the entry as `--index-info` takes it.
  const lines = (await theirs.bytes(['ls-files', '-v', '-s', '-z'])).toString('latin1').split('\0').slice(0, -1);
  if (!lines.length) return { marked, touched: [] };
  for (const line of lines) {
    const name = line.slice(line.indexOf('\t') + 1);
    if (!name || name === './') throw new CompareError(409, 'This worktree’s index has files without a name.');
    if (/^[a-zS]/.test(line)) marked.add(Buffer.from(name, 'latin1').toString('utf8'));
  }
  const entries = lines.map((line) => `${line.slice(2)}\0`).join('');
  await run.git(['update-index', '-z', '--index-info'], Buffer.from(entries, 'latin1'));
  // 1 when a file changed, which is asked for next.
  await run.ask(['-C', tree.path, 'update-index', '-q', '--refresh', '--unmerged', '--ignore-submodules']);
  return { marked, touched: await changedFiles(tree, theirs) };
}

/** Both parts of a split index, copied and made one here, never in the project. */
async function joinIndex(shared: string, own: string, run: Run): Promise<void> {
  await writeFile(join(own, basename(shared)), (await readPlain(shared, MAX_INDEX)).data);
  // Git looks for that part in its own folder.
  await writeFile(join(own, 'HEAD'), `${'0'.repeat(40)}\n`);
  await run.with({ ...run.env, GIT_DIR: own }).git(['update-index', '--no-split-index', '--force-write-index']);
}

/** One file's bytes as they are, as git stores them, in this comparison's own object folder. */
async function writeBlob(data: Buffer, algorithm: string, objects: string): Promise<string> {
  const stored = Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]);
  const id = createHash(algorithm).update(stored).digest('hex');
  await mkdir(join(objects, id.slice(0, 2)), { recursive: true });
  await writeFile(join(objects, id.slice(0, 2), id.slice(2)), await promisify(deflate)(stored, { level: 1 }));
  return id;
}

const STATES: Record<string, ComparedFile['state']> = { A: 'added', D: 'deleted', R: 'renamed' };

interface Listed extends ComparedFile {
  /** The two contents by their object: zeros where there is none, empty where NERV did not read it. */
  blobs: [before: string, after: string];
}

const NO_COMMANDS = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--no-color', '--no-relative'];
const DIFF = ['diff-tree', '-r', '-M', '-l1000', ...NO_COMMANDS];
const SAME_ENDINGS = '--ignore-cr-at-eol';

/** `diff-tree -z --raw --numstat`: every file's modes and blobs, then every file's lines. */
async function listFiles(run: Run, before: string, after: string): Promise<Listed[]> {
  const out = await run.git([...DIFF, '-z', '--raw', '--numstat', '--no-abbrev', before, after, '--']);
  const fields = out.split('\0');
  const files: Listed[] = [];
  let at = 0;
  for (; fields[at]?.startsWith(':');) {
    const [was, is, ...rest] = fields[at++]!.slice(1).split(' ');
    const [oldBlob, blob, letter] = rest as [string, string, string];
    const from = letter.startsWith('R') ? { from: fields[at++]! } : {};
    const state = STATES[letter[0]!] ?? 'modified';
    const turned = state === 'added' || state === 'deleted' ? undefined : turnedTo(was!, is!);
    const kind = [was, is].includes('160000') ? 'repository' : [was, is].includes('120000') ? 'link' : undefined;
    files.push({
      path: fields[at++]!,
      ...from,
      state,
      ...(turned ? { turned } : {}),
      ...(kind ? { missing: kind } : {}),
      blobs: [oldBlob, blob],
    });
  }
  const lines = readCounts(fields.slice(at));
  for (const file of files) {
    const counted = lines.get(file.path);
    if ([file.path, file.from].some((name) => name && unusable(name))) file.missing = 'name';
    else if (counted && file.missing !== 'repository') Object.assign(file, counted);
    else file.missing ??= 'binary';
  }
  // A checkout made with other line endings differs in every line: counted again without them.
  const both = files.filter((f) => !f.missing && f.added && f.removed);
  if (both.length) {
    const rest = readCounts(
      (await run.git([...DIFF, '-z', '--numstat', SAME_ENDINGS, before, after, '--'])).split('\0'),
    );
    for (const file of both) {
      const { added, removed } = rest.get(file.path) ?? { added: 0, removed: 0 };
      if (added === file.added && removed === file.removed) continue;
      Object.assign(file, { added, removed, lineEndings: true });
    }
  }
  return files;
}

/** `--numstat -z`: added, removed and the name, or an empty name and then the two of a renamed file; none of a binary. */
function readCounts(fields: readonly string[]): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  for (let at = 0; fields[at]; at++) {
    const [added, removed, ...name] = fields[at]!.split('\t');
    let path = name.join('\t');
    if (!path) path = fields[(at += 2)]!;
    if (added !== '-') counts.set(path, { added: Number(added), removed: Number(removed) });
  }
  return counts;
}

/** A file that is not compared: no lines, and why. */
function leaveOut(file: Listed, why: Missing): void {
  delete file.added;
  delete file.removed;
  delete file.lineEndings;
  file.missing = why;
}

/** Files of a worktree that were not read: listed with what is known, never as unchanged. */
function addNotRead(files: Listed[], side: 'before' | 'after', notRead: readonly NotRead[]): void {
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const { path, tracked, why, size } of notRead) {
    let file = byPath.get(path);
    if (!file) {
      const lone = side === 'after' ? 'added' : 'deleted';
      file = { path, state: tracked ? 'modified' : lone, blobs: ['', ''] };
      files.push(file);
      // Not in the index: the other side has it, so git's list said that this side has not.
    } else if (!tracked) file.state = 'modified';
    leaveOut(file, why);
    file.blobs[side === 'after' ? 1 : 0] = '';
    if (size !== undefined) file[side] = size;
  }
}

/** Sorted by name, a worktree's files that git does not know after the others. */
function sortFiles(files: Listed[], untracked: readonly string[]): void {
  const unknown = new Set(untracked);
  for (const file of files) if (unknown.has(file.path)) file.untracked = true;
  const group = (file: Listed) => (file.untracked ? 1 : 0);
  files.sort((a, b) => group(a) - group(b) || (a.path < b.path ? -1 : 1));
}

/** A file under a filter is in a commit as the filter stored it, so with a worktree on the other side it says nothing. */
async function markFiltered(files: readonly Listed[], side: Resolved): Promise<void> {
  const kept = await side.filtered(files.flatMap((f) => [f.path, ...(f.from !== undefined ? [f.from] : [])]));
  for (const file of files)
    if (kept.has(file.path) || (file.from !== undefined && kept.has(file.from))) leaveOut(file, 'filter');
}

async function addSizes(run: Run, files: readonly Listed[]): Promise<void> {
  const known = (blob: string) => blob !== '' && !/^0+$/.test(blob);
  const wanted = [...new Set(files.flatMap((f) => (f.missing === 'repository' ? [] : f.blobs.filter(known))))];
  if (!wanted.length) return;
  const out = await run.git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], wanted.join('\n') + '\n');
  const sizes = new Map(
    out
      .trimEnd()
      .split('\n')
      .map((l) => [l.split(' ')[0]!, Number(l.split(' ')[1])]),
  );
  for (const file of files) {
    file.before = sizes.get(file.blobs[0]) ?? file.before;
    file.after = sizes.get(file.blobs[1]) ?? file.after;
    if (Math.max(file.before ?? 0, file.after ?? 0) > MAX_TEXT && (!file.missing || file.missing === 'binary'))
      file.missing = 'large';
  }
}

export interface CompareOptions {
  timeoutMs?: number;
  readMs?: number;
  /** Called once the comparison has its place, before it reads: one that is refused never calls it. */
  started?: () => Promise<void>;
  /** The clock of the reading of files, for its test. */
  now?: () => number;
}
let running = 0;

/** Runs one read with its time limit and its own folder, at most `MAX_RUNNING` at a time. */
export async function comparing<T>(
  repo: AllowedCodingRepo,
  { timeoutMs = COMPARE_TIMEOUT_MS, readMs = COMPARE_READ_MS, now = () => performance.now(), started }: CompareOptions,
  work: (state: Comparison) => Promise<T>,
): Promise<T> {
  if (running >= MAX_RUNNING) throw new CompareError(503, 'NERV is comparing other versions; try again in a moment.');
  running++;
  try {
    await started?.();
    return await inScratch(repo, { timeoutMs, readMs, now }, work);
  } finally {
    running--;
  }
}

async function inScratch<T>(
  repo: AllowedCodingRepo,
  { timeoutMs, readMs, now }: Required<Pick<CompareOptions, 'timeoutMs' | 'readMs' | 'now'>>,
  work: (state: Comparison) => Promise<T>,
): Promise<T> {
  let scratch: string | undefined;
  const budget: Budget = { total: timeoutMs, left: timeoutMs };
  const reading: Budget = { total: readMs, left: readMs };
  try {
    scratch = await mkdtemp(join(tmpdir(), 'nerv-compare-objects-'));
    const objects = join(scratch, 'objects');
    await mkdir(objects);
    const { run, algorithm } = await openRepository(repo.localPath, budget);
    const env = {
      ...run.env,
      // No index: git takes a commit's file from the checkout when an index says that it is the same.
      GIT_INDEX_FILE: join(scratch, 'none'),
      GIT_OBJECT_DIRECTORY: objects,
      // Quoted, because git splits the list at every colon.
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(join(run.env.GIT_COMMON_DIR!, 'objects')),
    };
    return await work({ run: run.with(env), algorithm, scratch, budget, reading, now });
  } catch (e) {
    if (e instanceof CompareError) throw e;
    if ((e as { code?: string }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw new CompareError(409, 'These two versions differ in too many files to list.');
    // Git's own words can name folders and files, so they stay out of the answer.
    throw new CompareError(409, 'Git could not compare these two versions.');
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Both names are checked before git runs for either. */
export function checkSides({ from, to }: CompareRequest): void {
  for (const side of [from, to]) parseSide(side);
}

async function compareLists(repo: AllowedCodingRepo, request: CompareRequest, state: Comparison) {
  const from = await resolveSide(repo, request.from, state);
  const to = await resolveSide(repo, request.to, state);
  const both = from.side.commit && to.side.commit;
  const common = (both && (await state.run.ask(['merge-base', from.side.commit!, to.side.commit!]))?.trim()) || null;
  const way: CompareWay = request.way === 'since-split' && common ? 'since-split' : 'everything';
  const before = way === 'since-split' ? common! : from.tree;
  const files = await listFiles(state.run, before, to.tree);
  if (way === 'everything') addNotRead(files, 'before', from.notRead);
  addNotRead(files, 'after', to.notRead);
  // Not `from` when the split is the first side: a commit, as the page compares it.
  if (way === 'everything') await markFiltered(files, from);
  await markFiltered(files, to);
  for (const file of files)
    if ([file.path, file.from].some((name) => name && closedByName(name))) file.missing = 'keys';
  sortFiles(files, [...(way === 'everything' ? from.untracked : []), ...to.untracked]);
  return { from: from.side, to: to.side, common, way, before, after: to.tree, files };
}

/** Every file of the list with its contents and what was not read, so a list that changed has another name. */
const listName = (files: readonly Listed[]) =>
  createHash('sha256')
    .update(JSON.stringify(files.map((f) => [f.path, f.from, f.state, f.missing, f.blobs, f.turned])))
    .digest('hex');

/** A name as the page gets it: it can hold a secret too, so that is hidden, and it can have any length. */
function shownName(name: string): string {
  const safe = redactOutput(name.slice(0, 20 * MAX_NAME));
  return safe.length > MAX_NAME ? `${safe.slice(0, MAX_NAME)}…` : safe;
}

const shown = ({ blobs: _, ...file }: Listed): ComparedFile => ({
  ...file,
  path: shownName(file.path),
  ...(file.from !== undefined ? { from: shownName(file.from) } : {}),
});

const shownSide = (side: CompareSide): CompareSide => ({
  ...side,
  side: redactOutput(side.side),
  ...(side.ref !== undefined ? { ref: redactOutput(side.ref) } : {}),
});

/** The files that differ between two versions of a project. */
export async function compareVersions(
  repo: AllowedCodingRepo,
  request: CompareRequest,
  options: CompareOptions = {},
): Promise<VersionComparison> {
  checkSides(request);
  return comparing(repo, options, async (state) => {
    const { files, from, to, common, way } = await compareLists(repo, request, state);
    const list = listName(files);
    const listed = files.slice(0, MAX_COMPARE_FILES);
    await addSizes(state.run, listed);
    const sum = (key: 'added' | 'removed') => files.reduce((n, f) => n + (f[key] ?? 0), 0);
    return {
      repo: repo.id,
      from: shownSide(from),
      to: shownSide(to),
      way,
      common,
      list,
      files: listed.map(shown),
      total: files.length,
      added: sum('added'),
      removed: sum('removed'),
      unread: files.filter((f) => f.missing === 'unread').length,
      limits: {
        files: MAX_COMPARE_FILES,
        gitSeconds: state.budget.total / 1000,
        readSeconds: state.reading.total / 1000,
        textBytes: MAX_TEXT,
      },
    };
  });
}

/** The `n`th file of that list with its two texts; refused when the two versions no longer give the same list. */
export async function compareFile(
  repo: AllowedCodingRepo,
  request: CompareRequest & { list: string; n: number },
  options: CompareOptions = {},
): Promise<FileComparison> {
  checkSides(request);
  return comparing(repo, options, async (state) => {
    const { files, before, after } = await compareLists(repo, request, state);
    if (listName(files) !== request.list)
      throw new CompareError(409, 'These versions have changed since: compare them again.');
    const file = files.slice(0, MAX_COMPARE_FILES)[request.n];
    if (!file) throw new CompareError(404, 'No such changed file.');
    await addSizes(state.run, [file]);
    const { missing: why, from, path } = file;
    // Not read here, so the tree holds an older text of it, if any: only why is said.
    const unread = (i: 0 | 1) => {
      if (file.state === (['added', 'deleted'] as const)[i]) return { missing: 'absent' as const };
      const size = [file.before, file.after][i];
      return { missing: why!, ...(size !== undefined ? { size } : {}) };
    };
    if (why && (!['binary', 'large', 'link'].includes(why) || file.blobs.includes('')))
      return { file: shown(file), before: unread(0), after: unread(1) };
    const texts = await readFileTexts(
      repo.localPath,
      { commit: before, path: from ?? path },
      { commit: after, path },
      state.run.bytes,
    );
    return { file: shown(file), ...texts };
  });
}

/** What can be compared in a project, for the page to choose from. */
export function compareSides(repo: AllowedCodingRepo, options: CompareOptions = {}): Promise<CompareSides> {
  return comparing(repo, options, async ({ run }) => {
    const format = '--format=%(refname:strip=2)';
    const refs = await run.git([
      'for-each-ref',
      format,
      '--sort=-committerdate',
      `--count=${MAX_BRANCHES}`,
      'refs/heads',
      'refs/remotes',
    ]);
    const branches = refs.split('\n').filter((b) => b && !b.endsWith('/HEAD'));
    const trees = await worktrees(repo.localPath);
    // A name that holds a secret cannot be given, nor chosen by a hidden one.
    const safe = (name: string) => redactOutput(name) === name;
    const [branchesShown, treesShown] = [
      branches.filter((b) => BRANCH.test(b) && safe(b)),
      trees.filter(({ name }) => safe(name)),
    ];
    return {
      repo: repo.id,
      defaultBranch: repo.defaultBranch,
      branches: branchesShown,
      worktrees: treesShown.map(({ name, head }) => ({
        name,
        branch: head && 'branch' in head ? redactOutput(head.branch) : null,
      })),
      hidden: branches.length - branchesShown.length + trees.length - treesShown.length,
    };
  });
}
