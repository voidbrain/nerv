import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { besideJobsGitEnv } from './coding-job.ts';
import { remoteGitText } from './remote-git.ts';

/**
 * F-228-T03: a coding job that needs an npm package stops with a structured request instead of installing it (a job
 * has no network and no `npm install`, B-375). The gate decides: a package already used at that exact version in
 * another of the owner's repositories, or on the owner's allowlist, is pre-approved; anything else needs the owner.
 * The gate takes no lane and no job: a lane (F-223) never covers a package nobody approved.
 */
export interface PackageRequest {
  name: string;
  version: string;
  dev: boolean;
  why: string;
}

export const PACKAGE_REQUEST_MARK = 'NERV-PACKAGE-REQUEST';

/** npm's rule for a package name (lowercase, optional scope, at most 214 characters). */
const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
/** An exact semantic version: no range, tag, URL or path. */
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/**
 * The last request line of an agent's final text, checked; undefined when the job asked for nothing. `hide` hides a
 * secret in its why (B-598-T03), before it is cut: a part of one no longer looks like one.
 */
export function parsePackageRequest(
  text: string,
  hide: (why: string) => string = (why) => why,
): PackageRequest | { error: string } | undefined {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith(PACKAGE_REQUEST_MARK + ' '))
    .pop();
  if (!line) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(line.slice(PACKAGE_REQUEST_MARK.length + 1));
  } catch {
    return { error: 'the package request is not JSON' };
  }
  const r = raw as Record<string, unknown>;
  if (
    !r ||
    typeof r !== 'object' ||
    Array.isArray(r) ||
    Object.keys(r).some((k) => !['name', 'version', 'dev', 'why'].includes(k))
  )
    return { error: 'a package request has only name, version, dev and why' };
  if (typeof r.name !== 'string' || r.name.length > 214 || !NAME.test(r.name))
    return { error: 'the package name is not an npm package name' };
  if (typeof r.version !== 'string' || !VERSION.test(r.version))
    return { error: 'the version must be exact (1.2.3), not a range, tag or URL' };
  if (r.dev !== undefined && typeof r.dev !== 'boolean') return { error: 'dev is true or false' };
  const why =
    typeof r.why === 'string'
      ? hide(r.why)
          .replace(/[\u0000-\u001f\u007f]+/g, ' ')
          .trim()
          .slice(0, 200)
      : '';
  if (!why) return { error: 'a package request says why' };
  return { name: r.name, version: r.version, dev: r.dev === true, why };
}

export interface LockEntry {
  name: string;
  version: string;
  resolved?: string;
  integrity?: string;
}

/** A v2 or v3 lockfile's packages by path; a link or workspace folder has no version and is left out. */
export function lockEntries(text: string): Map<string, LockEntry & { raw: Record<string, unknown> }> {
  let lock: { lockfileVersion?: unknown; packages?: unknown };
  try {
    lock = JSON.parse(text);
  } catch {
    throw new Error('The lockfile is not JSON.');
  }
  if ((lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) || !lock.packages || typeof lock.packages !== 'object')
    throw new Error('The lockfile is not npm lockfile version 2 or 3.');
  const out = new Map<string, LockEntry & { raw: Record<string, unknown> }>();
  for (const [path, value] of Object.entries(lock.packages as Record<string, Record<string, unknown>>)) {
    const at = path.lastIndexOf('node_modules/');
    if (at < 0 || !value || typeof value.version !== 'string') continue;
    const name = typeof value.name === 'string' ? value.name : path.slice(at + 'node_modules/'.length);
    out.set(path, {
      name,
      version: value.version,
      ...(typeof value.resolved === 'string' ? { resolved: value.resolved } : {}),
      ...(typeof value.integrity === 'string' ? { integrity: value.integrity } : {}),
      raw: value,
    });
  }
  return out;
}

/** Name, then version, then the integrities seen for it. */
export type KnownPackages = Map<string, Map<string, Set<string>>>;

/** The packages the given lockfiles use; an unreadable lockfile adds nothing, so its packages stay unknown. */
export function knownPackages(lockTexts: readonly string[]): KnownPackages {
  const known: KnownPackages = new Map();
  for (const text of lockTexts) {
    let entries;
    try {
      entries = lockEntries(text);
    } catch {
      continue;
    }
    for (const e of entries.values()) {
      const versions = known.get(e.name) ?? new Map<string, Set<string>>();
      known.set(e.name, versions);
      const sris = versions.get(e.version) ?? new Set<string>();
      versions.set(e.version, sris);
      if (e.integrity) sris.add(e.integrity);
    }
  }
  return known;
}

/** Git options for every read NERV does in a repository a job touched: no fsmonitor, no automatic maintenance. */
export const GIT_GUARD = ['-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0'];

const MAX = 64 * 1024 * 1024;
/** One git call as a child process the event loop does not wait for (B-436-T13). */
const gitOut = (repo: string, args: string[], input?: Buffer) =>
  new Promise<Buffer>((done, fail) => {
    const options = { encoding: 'buffer', maxBuffer: MAX, env: besideJobsGitEnv(repo) } as const;
    const child = execFile('git', [...GIT_GUARD, '-C', repo, ...args], options, (e, out) => (e ? fail(e) : done(out)));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });

/** An object whose content hashes to its name: a swapped loose file or pack (B-392) reads as missing. */
async function verifiedObject(repo: string, type: 'commit' | 'tree' | 'blob', name: string): Promise<Buffer> {
  const raw = await gitOut(repo, ['cat-file', type, name]);
  if ((await gitOut(repo, ['hash-object', '-t', type, '--stdin'], raw)).toString().trim() !== name)
    throw new Error(`${name} does not match its content`);
  return raw;
}

const FETCH_TIMEOUT_MS = 30_000;

/**
 * A root file as it landed: the commit `origin` names for the branch (not the local ref, which a job can move), read
 * through objects that each hash to their name. Undefined when it cannot be read that way.
 */
export async function landedFile(
  repoPath: string,
  branch: string,
  file: string,
  timeoutMs = FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const repo = resolve(repoPath);
  try {
    const rawHead = await remoteGitText([...GIT_GUARD, '-C', repo, 'ls-remote', 'origin', `refs/heads/${branch}`], {
      outputBound: MAX,
      env: besideJobsGitEnv(repo),
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    const head = rawHead.split(/\s/)[0] ?? '';
    if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return undefined;
    const tree = /^tree ([0-9a-f]+)$/m.exec((await verifiedObject(repo, 'commit', head)).toString('utf8'))?.[1];
    if (!tree) return undefined;
    const raw = await verifiedObject(repo, 'tree', tree);
    const size = head.length / 2;
    for (let i = 0; i < raw.length;) {
      const space = raw.indexOf(0x20, i);
      const nul = raw.indexOf(0, space);
      const mode = raw.subarray(i, space).toString();
      const name = raw.subarray(space + 1, nul).toString('utf8');
      const id = raw.subarray(nul + 1, nul + 1 + size).toString('hex');
      i = nul + 1 + size;
      if (name === file)
        return mode === '100644' ? (await verifiedObject(repo, 'blob', id)).toString('utf8') : undefined;
    }
  } catch {
    // No origin, no such branch, an object missing or not matching its name.
  }
  return undefined;
}

/**
 * What the owner's other repositories use: the root lockfile each one's origin has on its default branch (what
 * landed: not the checkout's uncommitted state, nor a local ref a job could move). The job's own repository is left
 * out: its branch is what asks. Each is fetched first, so a stale checkout still counts.
 */
export async function readKnownPackages(
  repos: readonly { id: string; localPath: string; defaultBranch: string }[],
  exceptId: string,
  timeoutMs = FETCH_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<KnownPackages> {
  const texts: string[] = [];
  for (const r of repos) {
    if (r.id === exceptId) continue;
    // Owner 2026-12-14: "fetch first". A fetch that fails or times out counts nothing: the owner decides.
    try {
      await remoteGitText([...GIT_GUARD, '-C', resolve(r.localPath), 'fetch', '--quiet', 'origin', r.defaultBranch], {
        env: besideJobsGitEnv(r.localPath),
        timeoutMs,
        ...(signal ? { signal } : {}),
      });
    } catch {
      continue;
    }
    const text = await landedFile(r.localPath, r.defaultBranch, 'package-lock.json', timeoutMs, signal);
    if (text !== undefined) texts.push(text);
  }
  return knownPackages(texts);
}

export type GateVerdict = { decision: 'pre-approved' | 'owner' | 'refused'; why: string };

/** The gate for one package at one version (and, once resolved, its registry integrity). */
export function gatePackage(
  pkg: { name: string; version: string; integrity?: string },
  known: KnownPackages,
  allowlist: readonly string[],
): GateVerdict {
  const id = `${pkg.name}@${pkg.version}`;
  const sris = known.get(pkg.name)?.get(pkg.version);
  if (sris && pkg.integrity && sris.size > 0 && !sris.has(pkg.integrity))
    return { decision: 'refused', why: `${id}: its registry integrity differs from the one another repository uses` };
  if (allowlist.includes(id)) return { decision: 'pre-approved', why: `${id} is on the package allowlist` };
  if (sris) return { decision: 'pre-approved', why: `${id} is already used in another of your repositories` };
  const other = [...(known.get(pkg.name)?.keys() ?? [])];
  return other.length
    ? { decision: 'owner', why: `${id} is a changed version: your other repositories use ${other.join(', ')}` }
    : { decision: 'owner', why: `${id} is not used in your other repositories or on the allowlist` };
}
