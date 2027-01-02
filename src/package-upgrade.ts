/**
 * B-640-T02: a coding job's package request that names a newer version of a dependency. The version it replaces is read
 * from the default branch as it landed, never taken from the job's branch or words, and stands on the owner's card.
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { besideJobsGitEnv } from './coding-job.ts';
import { lockEntries, remoteHead, VERSION, type PackageRequest } from './package-request.ts';
import { remoteGitText } from './remote-git.ts';
import { GIT_GUARD, rootFile } from './verified-git.ts';

const run = promisify(execFile);

export const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** What an upgrade changes: the version in use, and whether it is in devDependencies. */
export interface Upgrade {
  replaces: string;
  dev: boolean;
}

/** Whether exact version `a` comes after `b`, by semantic versioning's own order. */
export function newerVersion(a: string, b: string): boolean {
  const parts = (v: string) => {
    const at = v.indexOf('-');
    const core = (at < 0 ? v : v.slice(0, at)).split('.');
    return { core, pre: at < 0 ? [] : v.slice(at + 1).split('.') };
  };
  const numeric = (s: string) => /^\d+$/.test(s);
  const order = (x: string, y: string): number => {
    if (numeric(x) && numeric(y)) return Number(BigInt(x) > BigInt(y)) - Number(BigInt(x) < BigInt(y));
    if (numeric(x) !== numeric(y)) return numeric(x) ? -1 : 1;
    return Number(x > y) - Number(x < y);
  };
  const [p, q] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const o = order(p.core[i]!, q.core[i]!);
    if (o) return o > 0;
  }
  // A version with no pre-release part comes after one with it.
  if (!p.pre.length || !q.pre.length) return !p.pre.length && q.pre.length > 0;
  for (let i = 0; i < Math.min(p.pre.length, q.pre.length); i++) {
    const o = order(p.pre[i]!, q.pre[i]!);
    if (o) return o > 0;
  }
  return p.pre.length > q.pre.length;
}

/** A file at the tip of a job's branch, byte for byte. */
export async function branchBytes(repoPath: string, branch: string, file: string): Promise<Buffer> {
  const args = [...GIT_GUARD, '-C', repoPath, 'cat-file', 'blob', `refs/heads/${branch}:${file}`];
  const env = besideJobsGitEnv(repoPath, process.env);
  return (await run('git', args, { encoding: 'buffer', env, maxBuffer: 64 * 1024 * 1024 })).stdout;
}
export const branchFile = async (...at: Parameters<typeof branchBytes>): Promise<string> =>
  (await branchBytes(...at)).toString('utf8');

/** package.json and package-lock.json at one commit; empty where the commit has none. */
export type PackageFiles = Record<'package.json' | 'package-lock.json', string>;
/** The packages that landed: on main now, and at the commit the job's branch left it. */
export interface Landed {
  main: PackageFiles;
  start: PackageFiles;
}
const listsOf = (packageJson: string, name: string): string[] => {
  const pkg = JSON.parse(packageJson || '{}') as Record<string, Record<string, unknown> | undefined>;
  return DEP_KEYS.filter((k) => pkg[k] && Object.hasOwn(pkg[k], name));
};
const lockedIn = (files: PackageFiles) =>
  files['package-lock.json'] ? lockEntries(files['package-lock.json']) : new Map<string, never>();

/**
 * The upgrade that a request asks for, or why it cannot be one; undefined for a package that is new. What is in use is
 * what landed says (B-640-T03): the job wrote its branch, so a branch that says otherwise is refused, never believed.
 */
export function upgradeOf(
  request: Pick<PackageRequest, 'name' | 'version'>,
  branch: PackageFiles,
  landed: Landed | undefined,
): Upgrade | { why: string } | undefined {
  const { name, version } = request;
  const path = `node_modules/${name}`;
  const lists = listsOf(branch['package.json'], name);
  if (!landed) return { why: `what the default branch uses could not be read, so ${name} is not taken for new` };
  const inUse = listsOf(landed.main['package.json'], name);
  const locked = lockedIn(branch);
  if (!lists.length && !inUse.length) {
    if (listsOf(landed.start['package.json'], name).length)
      return { why: `${name} was a dependency at the job's start commit, and the job's branch no longer has it` };
    // Another package's part, or one under another name (an alias): the lockfile names it. Main first: the job makes
    // its branch's history, and so which commit counts as its start.
    for (const [at, files] of [
      ['main', landed.main],
      ['its start commit', landed.start],
    ] as const)
      for (const [path, e] of lockedIn(files))
        if (e.name === name && !isDeepStrictEqual(locked.get(path)?.raw, e.raw))
          return { why: `${name} is in use as ${path}, and the job's branch differs from ${at} there` };
    return undefined;
  }
  const already = `${name} is already a dependency in package.json`;
  const now = locked.get(path);
  const was = lockedIn(landed.main).get(path);
  if (!isDeepStrictEqual(lists, inUse) || !isDeepStrictEqual(now?.raw, was?.raw))
    return { why: `${already}, and the job's branch differs from main there` };
  if (!was || was.name !== name || !VERSION.test(was.version))
    return { why: `${already}, and the lockfile does not say at which version` };
  if (lists.length > 1 || (lists[0] !== 'dependencies' && lists[0] !== 'devDependencies'))
    return { why: `${already}, in ${lists.join(' and ')}: NERV changes only one in dependencies or devDependencies` };
  if (!newerVersion(version, was.version))
    return { why: `${already}, and ${version} is not newer than ${was.version}` };
  return { replaces: was.version, dev: lists[0] === 'devDependencies' };
}

/**
 * What landed, for a job's branch: package.json and the lockfile on origin's default branch, and at the commit the
 * branch left it, each read through objects that hash to their names. Undefined when any of it cannot be read; a commit
 * without the file is read, and has none.
 */
export async function landedFiles(
  repoPath: string,
  branch: string,
  baseBranch: string,
  signal?: AbortSignal,
): Promise<Landed | undefined> {
  const git = { cwd: resolve(repoPath), env: besideJobsGitEnv(repoPath), ...(signal ? { signal } : {}) };
  const at = async (commit: string): Promise<PackageFiles> => {
    const [pkg, lock] = [await rootFile(git, commit, 'package.json'), await rootFile(git, commit, 'package-lock.json')];
    return { 'package.json': pkg ?? '', 'package-lock.json': lock ?? '' };
  };
  try {
    const main = await remoteHead(repoPath, baseBranch, signal);
    if (!main) return undefined;
    // Main may have moved since the job began. No local ref is written, so no other fetch is in its way.
    const fetch = ['fetch', '--quiet', '--no-tags', '--refmap=', '--no-write-fetch-head', 'origin', main];
    const has = run('git', [...GIT_GUARD, 'cat-file', '-e', `${main}^{commit}`], git);
    const known = await has.then(
      () => true,
      () => false,
    );
    if (!known)
      await remoteGitText([...GIT_GUARD, '-C', git.cwd, ...fetch], {
        env: git.env,
        timeoutMs: 30_000,
        ...(signal ? { signal } : {}),
      });
    // The history as it was committed, not as a local object may replace it.
    const env = { ...git.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' };
    const base = await run('git', [...GIT_GUARD, 'merge-base', `refs/heads/${branch}`, main], { ...git, env });
    const landed = { main: await at(main), start: await at(base.stdout.trim()) };
    for (const files of [landed.main, landed.start]) {
      listsOf(files['package.json'], '');
      lockedIn(files);
    }
    return landed;
  } catch {
    // No origin, no such branch, an object missing or not matching its name, or a file that is not JSON.
    return undefined;
  }
}

/**
 * What a finished job's request changes, before any card; the install reads all of it again. A branch whose files cannot
 * be read counts as one without them: the install refuses it.
 */
export async function requestedUpgrade(
  repo: { localPath: string; defaultBranch: string },
  branch: string,
  request: PackageRequest,
  signal: AbortSignal,
): Promise<Upgrade | { why: string } | undefined> {
  const landed = await landedFiles(repo.localPath, branch, repo.defaultBranch, signal);
  const read = (file: string) => branchFile(repo.localPath, branch, file);
  try {
    const files = { 'package.json': await read('package.json'), 'package-lock.json': await read('package-lock.json') };
    lockedIn(files);
    return upgradeOf(request, files, landed);
  } catch {
    return landed && upgradeOf(request, { 'package.json': '', 'package-lock.json': '' }, landed);
  }
}
