import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { commitOnJobTip, gitCommandEnv, jobGitDirs } from './coding-job.ts';
import { lockEntries, type GateVerdict, type PackageRequest } from './package-request.ts';
import { branchBytes, branchFile, DEP_KEYS, landedFiles, upgradeOf, type Upgrade } from './package-upgrade.ts';

/**
 * F-228-T04: installs an approved package for a coding job, outside the job's sandbox and never in its worktree.
 *
 * The job wrote its branch, so nothing on it is trusted: before npm runs, every dependency in its package.json (and
 * `overrides`) must be a registry version or range, and every lockfile entry not exactly as it landed on origin's
 * default branch must come from the registry with a sha512 integrity and pass the gate (F-228-T03) itself. Only then
 * do the two files go to a fresh folder (no `.npmrc`, no node_modules) where npm resolves the package with every
 * lifecycle script off, no user or global npm config and the registry named; after it, package.json may differ only by
 * the named dependency, nothing else already locked may change, and every new entry passes the same checks. npm then
 * fetches the tarballs into the cache (integrity checked, scripts off) so the job's `npm ci --offline` finds them, and
 * NERV commits only the two files on the job branch, with git given the job's Git folder by name (B-390).
 */
export const PUBLIC_REGISTRY = 'https://registry.npmjs.org';

export type InstallOutcome =
  | { ok: true; commit: string }
  /** `again` (B-640-T01): the package is not what stopped it, so asking the job again can help; `upgrade`: the owner is asked for one. */
  | { ok: false; why: string; owner?: string[]; again?: true; upgrade?: Upgrade };

export interface InstallInput {
  repoPath: string;
  worktreePath: string;
  branch: string;
  /** The repository's default branch: its lockfile on origin is the base nothing needs approving in. */
  baseBranch: string;
  request: PackageRequest;
  /** B-640-T02: the version in use that this one replaces, as the owner's card said; absent for a new package. */
  replaces?: string;
  /** The F-228-T03 gate for one resolved package. */
  gate: (pkg: { name: string; version: string; integrity?: string }) => GateVerdict;
  signal?: AbortSignal;
  /** Tests serve a registry on loopback; jobs use the public one. */
  registry?: string;
  /** npm's cache folder (default the owner's, which `npm ci --offline` in the job reads). */
  cache?: string;
  /**
   * B-651-T01: everything that can be known without installing, for the card: the same reading and the same npm
   * resolution in a folder of its own, and a fetch of what the project uses already. The package itself is not fetched,
   * and nothing is written or committed (`commit` is empty).
   */
  dryRun?: true;
}

const run = promisify(execFile);
const FILES = ['package.json', 'package-lock.json'] as const;
/** A registry version, range or tag: no URL, path, git, alias (`npm:`) or GitHub shorthand. */
const REGISTRY_SPEC = /^[A-Za-z0-9_.^~<>=|* -]*$/;
/**
 * B-651-T01: the other forms one that landed may have: a tarball in the repository, one at an address, another name for
 * a registry package. A folder and a Git address stay refused: npm would leave the first out of the lockfile, and run
 * Git with the owner's keys for the second.
 */
const LANDED_SPEC = /^((file:|https?:\/\/)[^#?]+\.(tgz|tar\.gz)$|npm:)/;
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

/** F-228-T07: a workspace folder inside the repository: no empty, . or .. segment. */
function safeWorkspacePath(path: string): boolean {
  return path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/** `workspaces` as one regular expression per folder pattern; undefined for anything but plain folders and `*`. */
function workspacePatterns(value: unknown): RegExp[] | undefined {
  const list = Array.isArray(value) ? value : (value as { packages?: unknown } | null)?.packages;
  if (!Array.isArray(list) || !list.length) return undefined;
  const out: RegExp[] = [];
  for (const p of list) {
    if (typeof p !== 'string' || !/^(\.\/)?[A-Za-z0-9_.@*-]+(\/[A-Za-z0-9_.@*-]+)*\/?$/.test(p) || p.includes('**'))
      return undefined;
    const clean = p.replace(/^\.\//, '').replace(/\/$/, '');
    // A . or .. segment could name a folder outside the repository; only git's own path check would stop it.
    if (!safeWorkspacePath(clean)) return undefined;
    out.push(
      new RegExp(
        '^' +
          clean
            .split('*')
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('[^/]+') +
          '$',
      ),
    );
  }
  return out;
}

/**
 * The first dependency, in the lists or anywhere in `overrides`, that npm would fetch from somewhere else. B-651-T01:
 * one that landed on the default branch exactly so (`landed`: its package.json) is not new, and does not stop another
 * package; its lockfile entry must be as it landed too (`checkLock`).
 */
function foreignSpec(pkg: Record<string, unknown>, landed?: Record<string, unknown>): string | undefined {
  const walk = (value: unknown, at: string, was: unknown): string | undefined => {
    if (typeof value === 'string')
      return REGISTRY_SPEC.test(value) || (value === was && LANDED_SPEC.test(value))
        ? undefined
        : `${at} by "${value}"`;
    if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) {
        const bad = walk(v, k, was && typeof was === 'object' ? (was as Record<string, unknown>)[k] : undefined);
        if (bad) return bad;
      }
    return undefined;
  };
  for (const key of [...DEP_KEYS, 'overrides']) {
    const bad = pkg[key] === undefined ? undefined : walk(pkg[key], key, landed?.[key]);
    if (bad) return bad;
  }
  return undefined;
}

/**
 * B-651-T01: what can be known without installing, before the owner is asked: the install as a dry run, with the
 * requested package taken as approved. The refusal the job gets, or undefined when the card may go.
 */
export async function lookBeforeCard(
  install: (input: InstallInput) => Promise<InstallOutcome>,
  a: {
    repo: { localPath: string; defaultBranch: string };
    res: { worktreePath: string; branch: string };
    pkg: PackageRequest;
    replaces: string | undefined;
    gate: InstallInput['gate'];
    signal: AbortSignal;
  },
): Promise<InstallOutcome | undefined> {
  const dry = await install({
    repoPath: a.repo.localPath,
    worktreePath: a.res.worktreePath,
    branch: a.res.branch,
    baseBranch: a.repo.defaultBranch,
    request: a.pkg,
    ...(a.replaces === undefined ? {} : { replaces: a.replaces }),
    gate: (p) =>
      p.name === a.pkg.name && p.version === a.pkg.version
        ? { decision: 'pre-approved', why: `${p.name}@${p.version}` }
        : a.gate(p),
    signal: a.signal,
    dryRun: true,
  });
  if (a.signal.aborted) return { ok: false, again: true, why: 'the job was stopped during the install' };
  return dry.ok ? undefined : withinCard(dry, a.pkg);
}

/**
 * A yes covers the named package at that version and nothing it brings: when the install asks for others, a card would
 * end in a refusal after the yes (B-651-T06 is to name them on it), so the job gets the reason and nobody is asked.
 */
export function withinCard(out: InstallOutcome, { name, version }: PackageRequest): InstallOutcome {
  const id = `${name}@${version}`;
  const others = out.ok ? [] : (out.owner ?? []).filter((o) => o !== id);
  return others.length ? { ok: false, why: `${id} brings ${others.join(', ')}, not approved yet` } : out;
}

/**
 * B-651-T01: the tarballs in the repository that the lockfile names, for npm's folder, each with the checksum that
 * landed; or why the install cannot work. What comes from another address needs its checksum too.
 */
async function ownTarballs(
  repoPath: string,
  branch: string,
  lock: string,
  registry: string,
): Promise<Map<string, Buffer> | { why: string }> {
  const files = new Map<string, Buffer>();
  const { packages } = JSON.parse(lock) as { packages: Record<string, Record<string, unknown>> };
  for (const { resolved, integrity, link } of Object.values(packages)) {
    if (link || typeof resolved !== 'string' || resolved.startsWith(`${registry}/`)) continue;
    if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
      return { why: `the lockfile has no sha512 checksum for ${resolved}` };
    if (!resolved.startsWith('file:')) continue;
    const file = resolved.slice('file:'.length);
    // A file git cannot read is not in the repository: the next line refuses it and says so.
    const bytes = safeWorkspacePath(file) && (await branchBytes(repoPath, branch, file).catch(() => undefined));
    if (!bytes || `sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity)
      return { why: `${file} is not in the repository as the lockfile names it` };
    files.set(file, bytes);
  }
  return files;
}

/** package.json as it landed on the default branch; undefined when it cannot be read. */
function landedPackage(text: string | undefined): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text || '');
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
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
  const show = (file: string) => branchFile(repoPath, input.branch, file);
  let before: Record<(typeof FILES)[number], string>;
  let pkg: Record<string, unknown>;
  try {
    before = { 'package.json': await show('package.json'), 'package-lock.json': await show('package-lock.json') };
    pkg = JSON.parse(before['package.json']!);
    lockEntries(before['package-lock.json']!);
  } catch {
    return { ok: false, why: `the job branch has no readable package.json and npm lockfile (v2 or v3)` };
  }
  // B-640-T02: read again here, so that what the owner approved is what changes.
  const landed = await landedFiles(repoPath, input.branch, input.baseBranch, input.signal);
  const upgrade = upgradeOf(req, before, landed);
  if (upgrade && 'why' in upgrade) return { ok: false, why: upgrade.why };
  if (upgrade && input.replaces === undefined)
    return { ok: false, why: `${req.name} is already a dependency in package.json` };
  if (upgrade?.replaces !== input.replaces)
    return { ok: false, why: `${req.name} is in use at ${upgrade?.replaces ?? 'no version'}, not ${input.replaces}` };
  const dev = upgrade ? upgrade.dev : req.dev;
  const foreign = foreignSpec(pkg, landedPackage(landed?.main['package.json']));
  if (foreign) return { ok: false, why: `package.json names ${foreign}: only a registry version or range is allowed` };
  // F-228-T07: npm needs every workspace package.json to resolve; each is read from the branch and checked like the root.
  const members: Record<string, string> = {};
  if ('workspaces' in pkg) {
    const patterns = workspacePatterns(pkg.workspaces);
    if (!patterns)
      return { ok: false, why: 'package.json workspaces: only a list of folders, each with at most * segments' };
    const lockPaths = Object.keys((JSON.parse(before['package-lock.json']!) as { packages: object }).packages);
    for (const dir of lockPaths.filter((p) => p !== '' && !p.includes('node_modules/'))) {
      if (!safeWorkspacePath(dir) || !patterns.some((re) => re.test(dir)))
        return { ok: false, why: `the lockfile has a workspace ${dir} that package.json does not name` };
      try {
        members[`${dir}/package.json`] = await show(`${dir}/package.json`);
        const bad = foreignSpec(JSON.parse(members[`${dir}/package.json`]!));
        if (bad)
          return { ok: false, why: `${dir}/package.json names ${bad}: only a registry version or range is allowed` };
      } catch {
        return { ok: false, why: `the workspace ${dir} has no readable package.json on the job branch` };
      }
    }
  }
  // No lockfile on main: every entry of the branch goes through the gate.
  const landedLock = JSON.parse(landed?.main['package-lock.json'] || '{}') as { packages?: object };
  const base = new Map<string, unknown>(Object.entries(landedLock.packages ?? {}));
  const branchLock = checkLock(before['package-lock.json']!, base, registry, input.gate);
  if (branchLock) return { ok: false, ...branchLock };
  const own = await ownTarballs(repoPath, input.branch, before['package-lock.json']!, registry);
  if ('why' in own) return { ok: false, why: own.why };

  const dir = mkdtempSync(join(tmpdir(), 'nerv-package-'));
  try {
    const asItWas = () => FILES.forEach((f) => writeFileSync(join(dir, f), before[f]!));
    asItWas();
    for (const [f, text] of [...own, ...Object.entries(members)]) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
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
      await npm(['install', id, '--package-lock-only', '--save-exact', dev ? '--save-dev' : '--save-prod']);
    } catch (e) {
      return { ok: false, why: `npm could not resolve ${id}: ${stderr(e)}` };
    }
    const after = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(dir, f), 'utf8')])) as Record<
      string,
      string
    >;
    const newPkg = JSON.parse(after['package.json']!) as Record<string, unknown>;
    const depKey = dev ? 'devDependencies' : 'dependencies';
    if (
      (newPkg[depKey] as Record<string, unknown> | undefined)?.[req.name] !== req.version ||
      DEP_KEYS.some(
        (k) => k !== depKey && (newPkg[k] as Record<string, unknown> | undefined)?.[req.name] !== undefined,
      ) ||
      !isDeepStrictEqual(withoutDep(newPkg, req.name), withoutDep(pkg, req.name))
    )
      return { ok: false, why: 'package.json changed beyond the named package' };

    const old = lockEntries(before['package-lock.json']!);
    const now = lockEntries(after['package-lock.json']!);
    const moved = upgrade ? `node_modules/${req.name}` : undefined;
    if (moved && (now.get(moved)?.name !== req.name || now.get(moved)?.version !== req.version))
      return { ok: false, why: `npm did not lock ${id}` };
    for (const [path, e] of old)
      if (path !== moved && !isDeepStrictEqual(now.get(path)?.raw, e.raw))
        return { ok: false, why: `the lockfile changed beyond the named package: ${path}` };
    const oldRoot = JSON.parse(before['package-lock.json']!).packages?.[''] ?? {};
    const newRoot = JSON.parse(after['package-lock.json']!).packages?.[''] ?? {};
    if (!isDeepStrictEqual(withoutDep(newRoot, req.name), withoutDep(oldRoot, req.name)))
      return { ok: false, why: 'the lockfile changed beyond the named package: its root' };
    const oldLock = JSON.parse(before['package-lock.json']!).packages as Record<string, unknown>;
    const newLockPackages = JSON.parse(after['package-lock.json']!).packages as Record<string, unknown>;
    for (const p of Object.keys(oldLock))
      if (p !== '' && !p.includes('node_modules/') && !isDeepStrictEqual(newLockPackages[p], oldLock[p]))
        return { ok: false, why: `the lockfile changed beyond the named package: workspace ${p}` };
    if (![...now.values()].some((e) => e.name === req.name && e.version === req.version))
      return { ok: false, why: `npm did not lock ${id}` };
    const newLock = checkLock(after['package-lock.json']!, base, registry, input.gate);
    if (newLock) return { ok: false, ...newLock };

    if (input.dryRun) {
      // Only what landed or is approved: the package itself is not fetched before the owner's yes.
      asItWas();
      try {
        await npm(['ci']);
      } catch (e) {
        return { ok: false, why: `npm could not fetch what the project already uses: ${stderr(e)}` };
      }
      return { ok: true, commit: '' };
    }
    // Tarballs into the cache, each checked against its lockfile integrity; scripts stay off.
    try {
      await npm(['ci']);
    } catch (e) {
      return { ok: false, why: `npm could not fetch ${id}: ${stderr(e)}` };
    }
    const what = upgrade ? `update ${req.name} from ${upgrade.replaces} to ${req.version}` : `add ${id}`;
    return await commitOnJobBranch(input, repoPath, after, `chore(deps): ${what} (NERV package request: ${req.why})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Writes the two files into the job's worktree and commits only them on the job's branch, as NERV's other commits there
 * (B-392 `commitOnJobTip`): plumbing in a Git folder of NERV's own, while the job's HEAD is still detached at the tip.
 */
async function commitOnJobBranch(
  input: InstallInput,
  repoPath: string,
  files: Record<string, string>,
  message: string,
): Promise<InstallOutcome> {
  try {
    const worktree = realpathSync(input.worktreePath);
    const dirs = jobGitDirs(worktree);
    if (realpathSync(dirs.repoPath) !== realpathSync(repoPath) || dirs.branch !== input.branch)
      return { ok: false, why: `${worktree} is not the ${input.branch} worktree of ${repoPath}` };
    for (const f of FILES)
      if (!lstatSync(join(worktree, f), { throwIfNoEntry: false })?.isFile())
        return { ok: false, why: `${f} in the job worktree is not a plain file` };
    for (const f of FILES) writeFileSync(join(worktree, f), files[f]!);
    const commit = await commitOnJobTip(worktree, message, (add) => add('--', ...FILES));
    if (!commit) return { ok: false, why: `${FILES.join(' and ')} did not change` };
    return { ok: true, commit };
  } catch (e) {
    return { ok: false, why: `the commit on ${input.branch} failed: ${stderr(e)}` };
  }
}
