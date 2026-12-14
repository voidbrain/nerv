import { execFile, execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { lockEntries, type GateVerdict, type PackageRequest } from './package-request.ts';

/**
 * F-228-T04: installs an approved package for a coding job, outside the job's sandbox and never in its worktree. The
 * job branch's package.json and lockfile are copied to a fresh folder (no `.npmrc`, no node_modules, no other file the
 * job wrote); npm resolves the package there from the public registry with every lifecycle script off and no user or
 * global npm config; each package new to the lockfile passes the gate (F-228-T03); nothing already locked may change.
 * Then npm fetches the tarballs into the cache (integrity checked, scripts off), so the job's `npm ci --offline`
 * finds them, and NERV commits only the two files on the job branch with git pointed at the job's Git folder by
 * name (B-390): no hook, fsmonitor or config the job wrote runs.
 */
export const PUBLIC_REGISTRY = 'https://registry.npmjs.org';

export type InstallOutcome = { ok: true; commit: string } | { ok: false; why: string; owner?: string[] };

export interface InstallInput {
  repoPath: string;
  worktreePath: string;
  branch: string;
  request: PackageRequest;
  /** The F-228-T03 gate for one resolved package. */
  gate: (pkg: { name: string; version: string; integrity?: string }) => GateVerdict;
  /** Tests serve a registry on loopback; jobs use the public one. */
  registry?: string;
  /** npm's cache folder (default the owner's, which `npm ci --offline` in the job reads). */
  cache?: string;
}

const run = promisify(execFile);
const FILES = ['package.json', 'package-lock.json'] as const;
const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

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

export async function installApprovedPackage(input: InstallInput): Promise<InstallOutcome> {
  const { request: req } = input;
  const registry = (input.registry ?? PUBLIC_REGISTRY).replace(/\/+$/, '');
  const id = `${req.name}@${req.version}`;
  const repoPath = resolve(input.repoPath);
  const show = (file: string) =>
    execFileSync('git', ['-C', repoPath, 'show', `refs/heads/${input.branch}:${file}`], {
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
      });
    try {
      await npm(['install', id, '--package-lock-only', '--save-exact', req.dev ? '--save-dev' : '--save-prod']);
    } catch (e) {
      return {
        ok: false,
        why: `npm could not resolve ${id}: ${String((e as { stderr?: string }).stderr ?? e).slice(0, 300)}`,
      };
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

    const added = [...now].filter(([path]) => !old.has(path)).map(([, e]) => e);
    if (!added.some((e) => e.name === req.name && e.version === req.version))
      return { ok: false, why: `npm did not lock ${id}` };
    const owner: string[] = [];
    for (const e of added) {
      const at = `${e.name}@${e.version}`;
      if (!e.resolved?.startsWith(registry + '/') || !e.integrity?.startsWith('sha512-'))
        return { ok: false, why: `${at} does not come from ${registry} with a sha512 integrity` };
      const verdict = input.gate({ name: e.name, version: e.version, integrity: e.integrity });
      if (verdict.decision === 'refused') return { ok: false, why: verdict.why };
      if (verdict.decision === 'owner') owner.push(at);
    }
    if (owner.length) return { ok: false, why: `needs your approval: ${owner.join(', ')}`, owner };

    // Tarballs into the cache, each checked against its lockfile integrity; scripts stay off.
    try {
      await npm(['ci']);
    } catch (e) {
      return {
        ok: false,
        why: `npm could not fetch ${id}: ${String((e as { stderr?: string }).stderr ?? e).slice(0, 300)}`,
      };
    }
    return commitOnJobBranch(input, repoPath, after, `chore(deps): add ${id} (NERV package request: ${req.why})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Writes the two files into the job's worktree and commits only them. Git gets the job's Git folder and the common
 * one by name, never through the worktree's `.git` file, with hooks and fsmonitor off (B-390).
 */
function commitOnJobBranch(
  input: InstallInput,
  repoPath: string,
  files: Record<string, string>,
  message: string,
): InstallOutcome {
  const worktree = realpathSync(input.worktreePath);
  const common = realpathSync(
    resolve(
      repoPath,
      execFileSync('git', ['-C', repoPath, 'rev-parse', '--git-common-dir'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }).trim(),
    ),
  );
  const env = {
    ...gitCommandEnv(),
    GIT_DIR: join(common, 'worktrees', basename(worktree)),
    GIT_COMMON_DIR: common,
    GIT_WORK_TREE: worktree,
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
      cwd: worktree,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    if (git('symbolic-ref', 'HEAD') !== `refs/heads/${input.branch}`)
      return { ok: false, why: `the job worktree is not on ${input.branch}` };
    for (const f of FILES) {
      const target = join(worktree, f);
      let plain = false;
      try {
        plain = lstatSync(target).isFile();
      } catch {
        plain = false;
      }
      if (!plain) return { ok: false, why: `${f} in the job worktree is not a plain file` };
    }
    for (const f of FILES) writeFileSync(join(worktree, f), files[f]!);
    git('add', '--', ...FILES);
    git('commit', '--no-verify', '-q', '-m', message, '--', ...FILES);
    return { ok: true, commit: git('rev-parse', 'HEAD') };
  } catch (e) {
    return {
      ok: false,
      why: `the commit on ${input.branch} failed: ${String((e as { stderr?: string }).stderr ?? e).slice(0, 300)}`,
    };
  }
}
