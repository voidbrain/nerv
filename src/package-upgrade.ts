/**
 * B-640-T02: a coding job's package request that names a newer version of a dependency. The version it replaces is read
 * from the default branch as it landed, never taken from the job's branch or words, and stands on the owner's card.
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { besideJobsGitEnv } from './coding-job.ts';
import { landedFile, lockEntries, VERSION, type PackageRequest } from './package-request.ts';
import { GIT_GUARD } from './verified-git.ts';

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

/** A file at the tip of a job's branch. */
export async function branchFile(repoPath: string, branch: string, file: string): Promise<string> {
  const args = [...GIT_GUARD, '-C', repoPath, 'cat-file', 'blob', `refs/heads/${branch}:${file}`];
  const env = besideJobsGitEnv(repoPath, process.env);
  return (await run('git', args, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 })).stdout;
}

/** package.json and package-lock.json at one commit. */
export type PackageFiles = Record<'package.json' | 'package-lock.json', string>;
const listsOf = (packageJson: string, name: string): string[] => {
  const pkg = JSON.parse(packageJson) as Record<string, Record<string, unknown> | undefined>;
  return DEP_KEYS.filter((k) => pkg[k] && Object.hasOwn(pkg[k], name));
};

/** The upgrade that a request asks for, or why it cannot be one; undefined when the branch does not name the package. */
export function upgradeOf(
  request: Pick<PackageRequest, 'name' | 'version'>,
  branch: PackageFiles,
  landed: PackageFiles | undefined,
): Upgrade | { why: string } | undefined {
  const { name, version } = request;
  const lists = listsOf(branch['package.json'], name);
  if (!lists.length) return undefined;
  const already = `${name} is already a dependency in package.json`;
  const path = `node_modules/${name}`;
  const now = lockEntries(branch['package-lock.json']).get(path);
  if (!landed) return { why: `${already}, and what the default branch uses could not be read` };
  const was = lockEntries(landed['package-lock.json']).get(path);
  if (!now || !was || was.name !== name || !VERSION.test(was.version))
    return { why: `${already}, and the lockfile does not say at which version` };
  if (!isDeepStrictEqual(now.raw, was.raw) || !isDeepStrictEqual(lists, listsOf(landed['package.json'], name)))
    return { why: `${already}, and the job's branch differs from main there` };
  if (lists.length > 1 || (lists[0] !== 'dependencies' && lists[0] !== 'devDependencies'))
    return { why: `${already}, in ${lists.join(' and ')}: NERV changes only one in dependencies or devDependencies` };
  if (!newerVersion(version, was.version))
    return { why: `${already}, and ${version} is not newer than ${was.version}` };
  return { replaces: was.version, dev: lists[0] === 'devDependencies' };
}

/** package.json and the lockfile as they landed on origin's default branch; undefined when either cannot be read. */
export async function landedFiles(
  repoPath: string,
  baseBranch: string,
  signal?: AbortSignal,
): Promise<PackageFiles | undefined> {
  const read = (file: string) => landedFile(repoPath, baseBranch, file, undefined, signal);
  const [pkg, lock] = [await read('package.json'), await read('package-lock.json')];
  return pkg === undefined || lock === undefined ? undefined : { 'package.json': pkg, 'package-lock.json': lock };
}

/**
 * The upgrade a finished job's request asks for, before any card. A branch whose files cannot be read is no upgrade: the
 * install reads them again and refuses.
 */
export async function requestedUpgrade(
  repo: { localPath: string; defaultBranch: string },
  branch: string,
  request: PackageRequest,
  signal: AbortSignal,
): Promise<Upgrade | { why: string } | undefined> {
  const read = (file: string) => branchFile(repo.localPath, branch, file);
  let files: PackageFiles;
  try {
    files = { 'package.json': await read('package.json'), 'package-lock.json': await read('package-lock.json') };
    if (!listsOf(files['package.json'], request.name).length) return undefined;
  } catch {
    return undefined;
  }
  return upgradeOf(request, files, await landedFiles(repo.localPath, repo.defaultBranch, signal));
}
