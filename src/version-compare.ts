import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, readlink, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { deflate } from 'node:zlib';
import { redactOutput } from './coding-job-output.ts';
import { gitCommandEnv, repositoryGitEnvAsync, withGitConfig, type AllowedCodingRepo } from './coding-job.ts';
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
  /** NERV could not read it. */
  | 'unreadable';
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
}

export class CompareError extends Error {
  readonly status: 400 | 404 | 409 | 503 | 504;
  constructor(status: CompareError['status'], message: string) {
    super(message);
    this.status = status;
  }
}

/** Only a project of the owner's configuration (codingRepos), by its id. */
export function compareProject(repos: readonly AllowedCodingRepo[], id: string): AllowedCodingRepo {
  const repo = repos.find((r) => r.id === id);
  if (!repo) throw new CompareError(404, 'NERV has no project with that id.');
  return repo;
}

/** No range, reflog, option or path: `refs/heads/` goes before it, and git still resolves it to a commit. */
const BRANCH = /^(?![-./])(?!.*(?:\.\.|\/\/|@\{))[\p{L}\p{N}._/+@#=,%!-]{1,200}$/u;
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
  git: (args: string[], input?: string) => Promise<string>;
  /** Git's exit code 1 is an answer ("none"), not a failure. */
  ask: (args: string[]) => Promise<string | null>;
  with: (env: NodeJS.ProcessEnv, budget?: Budget) => Run;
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
function runner(cwd: string, env: NodeJS.ProcessEnv, budget: Budget): Run {
  const bytes = async (args: string[], input = '') => {
    if (budget.left <= 0) throw tooSlow(budget);
    const start = performance.now();
    const child = execFileAsync('git', ['--no-pager', ...args], {
      cwd,
      env,
      timeout: Math.ceil(budget.left),
      killSignal: 'SIGKILL',
      encoding: 'buffer',
      maxBuffer: MAX_GIT_OUTPUT,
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
  const git = async (args: string[], input?: string) => (await bytes(args, input)).toString('utf8');
  return {
    env,
    bytes,
    git,
    ask: (args) =>
      git(args).catch((e: { code?: unknown }) => {
        if (e.code === 1) return null;
        throw e;
      }),
    with: (more, own = budget) => runner(cwd, more, own),
  };
}

const emptyTree = (algorithm: string) => createHash(algorithm).update('tree 0\0').digest('hex');

/** Git about this repository with nothing of its own running, and without another machine (a missing object is an error). */
async function openRepository(repoPath: string, budget: Budget): Promise<{ run: Run; algorithm: string }> {
  // The owner's own git settings hold, such as the files ignored everywhere; nothing that points git elsewhere does.
  const own = Object.fromEntries(Object.entries(gitCommandEnv()).filter(([name]) => !/^GIT_/i.test(name)));
  const base = withGitConfig(await repositoryGitEnvAsync(repoPath, own), {
    'core.hooksPath': '/dev/null',
    'core.untrackedCache': 'false',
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
  const filters = new Set(names.split('\0').flatMap((n) => (n ? [n.slice(0, n.lastIndexOf('.'))] : [])));
  const off = [...filters].flatMap((f) => [
    [`${f}.clean`, ''],
    [`${f}.smudge`, ''],
    [`${f}.process`, ''],
    [`${f}.required`, 'false'],
  ]);
  return {
    algorithm,
    run: first.with({ ...withGitConfig(env, Object.fromEntries(off)), GIT_ATTR_SOURCE: emptyTree(algorithm) }),
  };
}

/** A small file of a Git folder, never through a link. */
async function readPlain(path: string, max: number): Promise<{ data: Buffer; stat: Stats }> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max) throw new Error(`${basename(path)} is no file of at most ${max} bytes.`);
    const data = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(data, 0, stat.size, 0);
    return { data: data.subarray(0, bytesRead), stat };
  } finally {
    await file.close();
  }
}

interface Worktree {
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

/**
 * The project's worktrees in its own worktree folders. A coding job can write the entries of the shared Git folder, so
 * an entry that points anywhere else, or at a link, is none of them.
 */
async function worktrees(repoPath: string): Promise<Worktree[]> {
  const repo = resolve(repoPath);
  const homes: string[] = [];
  for (const home of [join(dirname(repo), `${basename(repo)}.worktrees`), join(repo, '.claude', 'worktrees')])
    await realpath(home).then(
      (real) => homes.push(real),
      () => undefined,
    );
  const admins = join(repo, '.git', 'worktrees');
  const found: Worktree[] = [];
  for (const name of (await readdir(admins).catch(() => [])).sort()) {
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
  const { run } = state;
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
  if (side.kind === 'branch' || side.kind === 'commit') {
    const commit =
      side.kind === 'branch'
        ? ((await commitOf(run, `refs/heads/${side.name}`)) ?? (await commitOf(run, `refs/remotes/${side.name}`)))
        : await commitOf(run, side.name);
    // A branch can have a name like a commit's number, and git takes the branch.
    if (!commit || (side.kind === 'commit' && !commit.startsWith(side.name)))
      throw new CompareError(404, `This project has no ${side.kind} ${side.name}.`);
    const ref = side.kind === 'branch' ? { ref: side.name } : {};
    return { side: { side: asked, ...ref, commit, uncommitted: false }, tree: commit, ...none };
  }
  const tree =
    side.kind === 'checkout'
      ? await worktreeAt('checkout', await realpath(repo.localPath), join(resolve(repo.localPath), '.git'))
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

const inTree = (path: string) =>
  !isAbsolute(path) && path.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part));

/** The worktree as it is on disk, ignored files left out, as a tree in the comparison's own object folder. */
async function worktreeTree(tree: Worktree, state: Comparison): Promise<Omit<Resolved, 'side'>> {
  const { algorithm, scratch } = state;
  const index = join(await mkdtemp(join(scratch, 'index-')), 'index');
  try {
    const { data, stat } = await readPlain(join(tree.admin, 'index'), MAX_INDEX);
    await writeFile(index, data);
    // Git reads a file again when it changed about when the index was written, so the copy must not look newer.
    const time = Math.floor(stat.mtimeMs / 1000);
    await utimes(index, time, time);
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
  const env: NodeJS.ProcessEnv = { ...state.run.env, GIT_WORK_TREE: tree.path, GIT_INDEX_FILE: index };
  const run = state.run.with(env, state.reading);
  const changed = (
    await run.git(['-C', tree.path, 'diff-files', '--name-only', '-z', '--no-ext-diff', '--ignore-submodules=all'])
  ).split('\0');
  const untracked = (await run.git(['-C', tree.path, 'ls-files', '-z', '--others', '--exclude-standard'])).split('\0');
  // Which files a filter keeps is asked with the repository's own attributes; asking runs none.
  const { GIT_ATTR_SOURCE: _, ...attributes } = env;
  const filtered = async (paths: readonly string[], budget = state.budget) => {
    const asked = paths.filter((path) => path && inTree(path));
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
      if (!inTree(path)) throw new CompareError(409, 'This worktree’s index names a file outside it.');
      if (state.now() >= readUntil) {
        skip('unread');
        continue;
      }
      // A name git gave in another encoding than UTF-8 cannot be found again.
      if (path.includes('\uFFFD')) {
        skip('name');
        continue;
      }
      const full = join(tree.path, path);
      const stat = (await plainFolder(dirname(path))) ? await lstat(full).catch(() => undefined) : undefined;
      if (!stat || !(stat.isFile() || stat.isSymbolicLink())) {
        if (tracked) removed.push(path);
        continue;
      }
      const limit = bytes + stat.size > MAX_WORKTREE_BYTES || entries.length >= MAX_WORKTREE_FILES;
      if (kept.has(path) || stat.size > MAX_COUNTED || limit) {
        skip(kept.has(path) ? 'filter' : stat.size > MAX_COUNTED ? 'large' : 'unread', stat.size);
        continue;
      }
      try {
        const link = stat.isSymbolicLink();
        const data = link ? Buffer.from(await readlink(full)) : (await readPlain(full, MAX_COUNTED)).data;
        bytes += data.length;
        const mode = link ? '120000' : stat.mode & 0o100 ? '100755' : '100644';
        entries.push(`${mode} ${await writeBlob(data, algorithm, run.env.GIT_OBJECT_DIRECTORY!)}\t${path}\0`);
      } catch {
        skip('unreadable', stat.size);
      }
    }
  state.reading.left = readUntil - state.now();
  const none = '0'.repeat(emptyTree(algorithm).length);
  const input = [...removed.map((path) => `0 ${none}\t${path}\0`), ...entries].join('');
  const writing = state.run.with(env);
  await writing.git(['update-index', '-z', '--index-info'], input);
  const made = (await writing.git(['write-tree', '--missing-ok', '--ignore-cache-tree'])).trim();
  return { tree: made, notRead, untracked: untracked.filter(Boolean), filtered };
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
    if ([file.path, file.from].some((name) => name?.includes('\uFFFD'))) file.missing = 'name';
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
  /** The clock of the reading of files, for its test. */
  now?: () => number;
}
let running = 0;

/** Runs one read with its time limit and its own folder, at most `MAX_RUNNING` at a time. */
async function comparing<T>(
  repo: AllowedCodingRepo,
  { timeoutMs = COMPARE_TIMEOUT_MS, readMs = COMPARE_READ_MS, now = () => performance.now() }: CompareOptions,
  work: (state: Comparison) => Promise<T>,
): Promise<T> {
  if (running >= MAX_RUNNING) throw new CompareError(503, 'NERV is comparing other versions; try again in a moment.');
  running++;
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
    running--;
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
  sortFiles(files, [...(way === 'everything' ? from.untracked : []), ...to.untracked]);
  return { from: from.side, to: to.side, common, way, before, after: to.tree, files };
}

/** Every file of the list with its contents and what was not read, so a list that changed has another name. */
const listName = (files: readonly Listed[]) =>
  createHash('sha256')
    .update(JSON.stringify(files.map((f) => [f.path, f.from, f.state, f.missing, f.blobs, f.turned])))
    .digest('hex');

/** As the page gets it: a name can hold a secret too, so it is hidden there. */
const shown = ({ blobs: _, ...file }: Listed): ComparedFile => ({
  ...file,
  path: redactOutput(file.path),
  ...(file.from !== undefined ? { from: redactOutput(file.from) } : {}),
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
      from,
      to,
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
    return {
      repo: repo.id,
      defaultBranch: repo.defaultBranch,
      branches: refs.split('\n').filter((b) => BRANCH.test(b) && !b.endsWith('/HEAD')),
      worktrees: (await worktrees(repo.localPath)).map(({ name, head }) => ({
        name,
        branch: head && 'branch' in head ? head.branch : null,
      })),
    };
  });
}
