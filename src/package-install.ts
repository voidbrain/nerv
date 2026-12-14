import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { GIT_GUARD, landedFile, lockEntries, type GateVerdict, type PackageRequest } from './package-request.ts';

/**
 * F-228-T04: installs an approved package for a coding job, outside the job's sandbox and never in its worktree.
 *
 * The job wrote its branch, so nothing on it is trusted: before npm runs, every dependency in its package.json (and
 * `overrides`) must be a registry version or range, and every lockfile entry not exactly as it landed on origin's
 * default branch must come from the registry with a sha512 integrity and pass the gate (F-228-T03) itself. Only then
 * do the two files go to a fresh folder (no `.npmrc`, no node_modules) where npm resolves the package with every
 * lifecycle script off, no user or global npm config and the registry named; after it, package.json may differ only by
 * the named dependency, nothing already locked may change, and every new entry passes the same checks. npm then
 * fetches the tarballs into the cache (integrity checked, scripts off) so the job's `npm ci --offline` finds them, and
 * NERV commits only the two files on the job branch, with git given the job's Git folder by name (B-390).
 */
export const PUBLIC_REGISTRY = 'https://registry.npmjs.org';

export type InstallOutcome = { ok: true; commit: string } | { ok: false; why: string; owner?: string[] };

export interface InstallInput {
  repoPath: string;
  worktreePath: string;
  branch: string;
  /** The repository's default branch: its lockfile on origin is the base nothing needs approving in. */
  baseBranch: string;
  request: PackageRequest;
  /** The F-228-T03 gate for one resolved package. */
  gate: (pkg: { name: string; version: string; integrity?: string }) => GateVerdict;
  signal?: AbortSignal;
  /** Tests serve a registry on loopback; jobs use the public one. */
  registry?: string;
  /** npm's cache folder (default the owner's, which `npm ci --offline` in the job reads). */
  cache?: string;
}

const run = promisify(execFile);
const FILES = ['package.json', 'package-lock.json'] as const;
const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
/** A registry version, range or tag: no URL, path, git, alias (`npm:`) or GitHub shorthand. */
const REGISTRY_SPEC = /^[A-Za-z0-9_.^~<>=|* -]*$/;
const stderr = (e: unknown) => String((e as { stderr?: string }).stderr ?? e).slice(0, 300);

/** package.json without `name` in its dependency lists: what must stay as it was. */
function withoutDep(pkg: Record<string, unknown>, name: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...pkg };
  for (const key of DEP_KEYS) {
    const deps = out[key] as Record<string, unknown> | undefined;
    if (!deps || typeof deps !== 'object') continue;
    const { [name]: _, ...rest } = deps;
    if (Object.keys(rest).length) out[key] = rest;
    else delete out[key];
  }
  return out;
}

/** The first dependency, in the lists or anywhere in `overrides`, that npm would fetch from somewhere else. */
function foreignSpec(pkg: Record<string, unknown>): string | undefined {
  const walk = (value: unknown, at: string): string | undefined => {
    if (typeof value === 'string') return REGISTRY_SPEC.test(value) ? undefined : `${at} by "${value}"`;
    if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) {
        const bad = walk(v, k);
        if (bad) return bad;
      }
    return undefined;
  };
  for (const key of [...DEP_KEYS, 'overrides']) {
    const bad = pkg[key] === undefined ? undefined : walk(pkg[key], key);
    if (bad) return bad;
  }
  return undefined;
}

/**
 * Every lockfile entry that is not exactly as it landed: its own registry tarball (the URL npm gives that name and
 * version, so an approved name cannot lock another package's code) with a sha512 integrity, and through the gate. A refusal stops; packages the owner has to decide are listed.
 */
function checkLock(
  text: string,
  base: Map<string, unknown>,
  registry: string,
  gate: InstallInput['gate'],
): { why: string; owner?: string[] } | undefined {
  const packages = (JSON.parse(text) as { packages: Record<string, Record<string, unknown>> }).packages;
  const owner: string[] = [];
  for (const [path, e] of Object.entries(packages)) {
    if (path === '' || isDeepStrictEqual(base.get(path), e)) continue;
    const name = typeof e.name === 'string' ? e.name : path.slice(path.lastIndexOf('node_modules/') + 13);
    const at = `${name}@${String(e.version)}`;
    if (
      e.link ||
      e.inBundle ||
      typeof e.version !== 'string' ||
      typeof e.resolved !== 'string' ||
      e.resolved !== `${registry}/${name}/-/${name.split('/').pop()}-${e.version}.tgz` ||
      typeof e.integrity !== 'string' ||
      !e.integrity.startsWith('sha512-')
    )
      return { why: `${at} (${path}) does not come from ${registry} with a sha512 integrity` };
    const verdict = gate({ name, version: e.version, integrity: e.integrity });
    if (verdict.decision === 'refused') return { why: verdict.why };
    if (verdict.decision === 'owner') owner.push(at);
  }
  return owner.length ? { why: `needs your approval: ${owner.join(', ')}`, owner } : undefined;
}

export async function installApprovedPackage(input: InstallInput): Promise<InstallOutcome> {
  const { request: req } = input;
  const registry = (input.registry ?? PUBLIC_REGISTRY).replace(/\/+$/, '');
  const id = `${req.name}@${req.version}`;
  const repoPath = resolve(input.repoPath);
  const show = (file: string) =>
    execFileSync('git', [...GIT_GUARD, '-C', repoPath, 'cat-file', 'blob', `refs/heads/${input.branch}:${file}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  let before: Record<string, string>;
  let pkg: Record<string, unknown>;
  try {
    before = { 'package.json': show('package.json'), 'package-lock.json': show('package-lock.json') };
    pkg = JSON.parse(before['package.json']!);
    lockEntries(before['package-lock.json']!);
  } catch {
    return { ok: false, why: `the job branch has no readable package.json and npm lockfile (v2 or v3)` };
  }
  if ('workspaces' in pkg) return { ok: false, why: 'repositories with npm workspaces are not supported yet' };
  if (DEP_KEYS.some((k) => (pkg[k] as Record<string, unknown> | undefined)?.[req.name] !== undefined))
    return { ok: false, why: `${req.name} is already a dependency in package.json` };
  const foreign = foreignSpec(pkg);
  if (foreign) return { ok: false, why: `package.json names ${foreign}: only a registry version or range is allowed` };
  let base = new Map<string, unknown>();
  try {
    const landed = landedFile(repoPath, input.baseBranch, 'package-lock.json');
    if (landed) base = new Map(Object.entries((JSON.parse(landed) as { packages?: object }).packages ?? {}));
  } catch {
    // An unreadable base: every entry of the branch goes through the gate.
  }
  const branchLock = checkLock(before['package-lock.json']!, base, registry, input.gate);
  if (branchLock) return { ok: false, ...branchLock };

  const dir = mkdtempSync(join(tmpdir(), 'nerv-package-'));
  try {
    for (const f of FILES) writeFileSync(join(dir, f), before[f]!);
    const [user, global] = [join(dir, '.npm-user'), join(dir, '.npm-global')];
    for (const f of [user, global]) writeFileSync(f, '');
    // A clean environment: no owner token, no user or global npm config, no lifecycle script, the registry named.
    const env: NodeJS.ProcessEnv = {
      PATH: gitCommandEnv().PATH,
      HOME: process.env.HOME,
      npm_config_userconfig: user,
      npm_config_globalconfig: global,
      npm_config_ignore_scripts: 'true',
      npm_config_registry: registry + '/',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
      ...(input.cache ? { npm_config_cache: input.cache } : {}),
    };
    const npm = (args: string[]) =>
      run('npm', [...args, '--ignore-scripts', '--registry', registry + '/'], {
        cwd: dir,
        env,
        timeout: 10 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    try {
      await npm(['install', id, '--package-lock-only', '--save-exact', req.dev ? '--save-dev' : '--save-prod']);
    } catch (e) {
      return { ok: false, why: `npm could not resolve ${id}: ${stderr(e)}` };
    }
    const after = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(dir, f), 'utf8')])) as Record<
      string,
      string
    >;
    const newPkg = JSON.parse(after['package.json']!) as Record<string, unknown>;
    const depKey = req.dev ? 'devDependencies' : 'dependencies';
    if (
      (newPkg[depKey] as Record<string, unknown> | undefined)?.[req.name] !== req.version ||
      !isDeepStrictEqual(withoutDep(newPkg, req.name), withoutDep(pkg, req.name))
    )
      return { ok: false, why: 'package.json changed beyond the named package' };

    const old = lockEntries(before['package-lock.json']!);
    const now = lockEntries(after['package-lock.json']!);
    for (const [path, e] of old)
      if (!isDeepStrictEqual(now.get(path)?.raw, e.raw))
        return { ok: false, why: `the lockfile changed beyond the named package: ${path}` };
    const oldRoot = JSON.parse(before['package-lock.json']!).packages?.[''] ?? {};
    const newRoot = JSON.parse(after['package-lock.json']!).packages?.[''] ?? {};
    if (!isDeepStrictEqual(withoutDep(newRoot, req.name), withoutDep(oldRoot, req.name)))
      return { ok: false, why: 'the lockfile changed beyond the named package: its root' };
    if (![...now.values()].some((e) => e.name === req.name && e.version === req.version))
      return { ok: false, why: `npm did not lock ${id}` };
    const newLock = checkLock(after['package-lock.json']!, base, registry, input.gate);
    if (newLock) return { ok: false, ...newLock };

    // Tarballs into the cache, each checked against its lockfile integrity; scripts stay off.
    try {
      await npm(['ci']);
    } catch (e) {
      return { ok: false, why: `npm could not fetch ${id}: ${stderr(e)}` };
    }
    return commitOnJobBranch(input, repoPath, after, `chore(deps): add ${id} (NERV package request: ${req.why})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The job's own Git folder: the `worktrees/<name>` entry whose `gitdir` names this worktree (git may number names). */
function jobGitDir(common: string, worktree: string): string | undefined {
  const root = join(common, 'worktrees');
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    try {
      const gitdir = readFileSync(join(root, name, 'gitdir'), 'utf8').trim();
      if (realpathSync(dirname(gitdir)) === worktree) return join(root, name);
    } catch {
      // Not a worktree entry, or one whose folder is gone.
    }
  }
  return undefined;
}

/**
 * Writes the two files into the job's worktree and commits only them. Git gets the job's Git folder and the common
 * one by name, never through the worktree's `.git` file, with hooks, fsmonitor and maintenance off (B-390).
 */
function commitOnJobBranch(
  input: InstallInput,
  repoPath: string,
  files: Record<string, string>,
  message: string,
): InstallOutcome {
  try {
    const worktree = realpathSync(input.worktreePath);
    const common = realpathSync(
      resolve(
        repoPath,
        execFileSync('git', [...GIT_GUARD, '-C', repoPath, 'rev-parse', '--git-common-dir'], {
          encoding: 'utf8',
          stdio: 'pipe',
        }).trim(),
      ),
    );
    const gitDir = jobGitDir(common, worktree);
    if (!gitDir) return { ok: false, why: `${worktree} is not a worktree of ${repoPath}` };
    const env = { ...gitCommandEnv(), GIT_DIR: gitDir, GIT_COMMON_DIR: common, GIT_WORK_TREE: worktree };
    const git = (...args: string[]) =>
      execFileSync('git', [...GIT_GUARD, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args], {
        cwd: worktree,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    if (git('symbolic-ref', 'HEAD') !== `refs/heads/${input.branch}`)
      return { ok: false, why: `the job worktree is not on ${input.branch}` };
    for (const f of FILES)
      if (!lstatSync(join(worktree, f), { throwIfNoEntry: false })?.isFile())
        return { ok: false, why: `${f} in the job worktree is not a plain file` };
    for (const f of FILES) writeFileSync(join(worktree, f), files[f]!);
    git('add', '--', ...FILES);
    git('commit', '--no-verify', '-q', '-m', message, '--', ...FILES);
    return { ok: true, commit: git('rev-parse', 'HEAD') };
  } catch (e) {
    return { ok: false, why: `the commit on ${input.branch} failed: ${stderr(e)}` };
  }
}
