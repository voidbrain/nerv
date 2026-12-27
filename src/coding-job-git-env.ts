/**
 * The environments NERV's git and gh run with in a repository and about a coding job's worktree (docs/decisions/
 * coding-jobs.md): the Git folders named outright, the good copy of the shared config while jobs run or after a stop
 * interrupted one (src/shared-git-config.ts), and nothing that a job could have written followed. Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  giveFolders,
  goodGitFolder,
  goodSharedConfig,
  linkGitFolder,
  movedConfig,
  mustBeDecided,
  runScratch,
} from './shared-git-config.ts';

const execFileAsync = promisify(execFile);

/**
 * B-196, B-199: where gh, git and the coding agents usually live when a service manager's PATH does not list them: the
 * system folders, then the user's own (`~/.local/bin` for Claude's installer, `~/.opencode/bin` for opencode's).
 */
export function toolDirs(home: string | undefined = process.env.HOME): string[] {
  // Linux only: on macOS a look into /home waits for its automounter, 16 to 81 ms each time (B-564-T02).
  const linux = process.platform === 'linux' ? ['/home/linuxbrew/.linuxbrew/bin'] : [];
  const system = ['/opt/homebrew/bin', '/usr/local/bin', ...linux];
  return home ? [...system, join(home, '.local', 'bin'), join(home, '.opencode', 'bin')] : system;
}

/**
 * B-192, B-196: the environment for git and gh commands NERV runs for PRs: NERV's own node directory first on PATH, so a
 * repository hook that runs `node` (the harness push guard) works under a service manager whose PATH has no node, and
 * the known tool folders that exist after it, so `gh` is found when the service's PATH lacks Homebrew.
 */
export function gitCommandEnv(
  base: NodeJS.ProcessEnv = process.env,
  dirs: readonly string[] = toolDirs(base.HOME),
): NodeJS.ProcessEnv {
  const listed = (base.PATH ?? '').split(delimiter).filter(Boolean);
  const extra = dirs.filter((d) => !listed.includes(d) && existsSync(d));
  return { ...base, PATH: [dirname(process.execPath), ...listed, ...extra].join(delimiter) };
}

/** B-376: the repository a coding job's worktree belongs to, from its path (`<repo>.worktrees/job-<id>`). */
export function jobRepoPath(worktreePath: string): string {
  const parent = dirname(worktreePath);
  if (!basename(worktreePath).startsWith('job-') || !parent.endsWith('.worktrees'))
    throw new Error(`${worktreePath} is not a coding-job worktree; name the repository to push from.`);
  return join(dirname(parent), basename(parent).slice(0, -'.worktrees'.length));
}

/**
 * B-376: the environment for git and gh on the push and PR path. A job writes its worktree (its `.git` file too) and the
 * common Git folder except its config and hooks, so git never runs in the worktree: it runs in the repository's own
 * checkout with its Git folder named outright (a `commondir` planted there is ignored), its hooks and push guard are
 * the checkout's, and no fsmonitor runs. A repository that reads per-worktree config, which the job could write, is
 * refused. F-239-T02: while coding jobs run there, or after a stop interrupted one, the Git folder is one of NERV's own
 * with the shared config of before them (`goodGitFolder`).
 */
export function repositoryGitEnv(repoPath: string, base: NodeJS.ProcessEnv = gitCommandEnv()): NodeJS.ProcessEnv {
  const gitDir = repositoryOwnGitDir(repoPath);
  const used = goodGitFolder(gitDir) ?? gitDir;
  const config = (key: string, fallback: string, ...type: string[]) =>
    execFileSync('git', repositoryConfigArgs(used, key, fallback, type), { encoding: 'utf8', stdio: 'pipe' }).trim();
  return repositoryEnvFrom(
    repoPath,
    base,
    gitDir,
    used,
    config('extensions.worktreeConfig', 'false', '--type=bool'),
    config('extensions.refStorage', 'files'),
  );
}

/**
 * B-436-T05: `repositoryGitEnv` with its two config reads as child processes the event loop does not wait for, for the
 * nervous process's job start and adoption; the same environment and the same refusals.
 */
export async function repositoryGitEnvAsync(
  repoPath: string,
  base: NodeJS.ProcessEnv = gitCommandEnv(),
): Promise<NodeJS.ProcessEnv> {
  const gitDir = repositoryOwnGitDir(repoPath);
  const used = goodGitFolder(gitDir) ?? gitDir;
  const config = async (key: string, fallback: string, ...type: string[]) =>
    (await execFileAsync('git', repositoryConfigArgs(used, key, fallback, type), { encoding: 'utf8' })).stdout.trim();
  const [worktreeConfig, refStorage] = await Promise.all([
    config('extensions.worktreeConfig', 'false', '--type=bool'),
    config('extensions.refStorage', 'files'),
  ]);
  return repositoryEnvFrom(repoPath, base, gitDir, used, worktreeConfig, refStorage);
}

function repositoryOwnGitDir(repoPath: string): string {
  const gitDir = join(resolve(repoPath), '.git');
  if (!existsSync(gitDir) || !statSync(gitDir).isDirectory())
    throw new Error(`${repoPath} has no .git folder: NERV pushes only from a repository's own checkout.`);
  return gitDir;
}

const repositoryConfigArgs = (gitDir: string, key: string, fallback: string, type: string[]) => [
  'config',
  '--file',
  join(gitDir, 'config'),
  ...type,
  `--default=${fallback}`,
  key,
];

/**
 * B-493-T16: for a diff of two commits that decides on a push or shows it to the owner: it names a submodule too, which
 * `diff.ignoreSubmodules` below and a job's own `.gitmodules` leave out, in one line, with no Git run inside it. A diff
 * of a worktree goes without: Git would go into the submodule.
 */
export const SUBMODULES_TOO = ['--ignore-submodules=none', '--submodule=short'] as const;

/** For every git that reads a job's worktree: a repository nested in it is not the job's change. Given as an option each time. */
export const NESTED_OUT = '--ignore-submodules=all';

function repositoryEnvFrom(
  repoPath: string,
  base: NodeJS.ProcessEnv,
  gitDir: string,
  used: string,
  worktreeConfig: string,
  refStorage: string,
): NodeJS.ProcessEnv {
  if (worktreeConfig === 'true')
    throw new Error(
      `${repoPath} sets extensions.worktreeConfig: a coding job could write the config git reads, so NERV does not push from it.`,
    );
  // B-376: a reftable repository keeps a job's HEAD in ref tables in its admin folder, which the job writes, and git
  // follows `../` in a table name there (up to deleting a shared table after compaction).
  if (refStorage !== 'files')
    throw new Error(
      `${repoPath} sets extensions.refStorage (reftable): a coding job could write the ref tables git reads, so NERV runs no coding job in it.`,
    );
  // B-409: git's ref store follows a `commondir` file in GIT_DIR even when GIT_COMMON_DIR is set, and only a job could
  // have planted one in a checkout's own Git folder. With one there, every ref write through this environment is
  // refused by git itself (GIT_QUARANTINE_PATH: "ref updates forbidden inside quarantine environment"); reads go on.
  const planted = !!lstatSync(join(gitDir, 'commondir'), { throwIfNoEntry: false });
  // No fsmonitor, and no recursion into a submodule the job's index names (git would run it with that submodule's own
  // Git folder and config).
  return withGitConfig(
    {
      ...base,
      GIT_DIR: used,
      GIT_COMMON_DIR: used,
      GIT_WORK_TREE: resolve(repoPath),
      ...(planted ? { GIT_QUARANTINE_PATH: join(gitDir, 'objects') } : {}),
    },
    { 'core.fsmonitor': 'false', 'diff.ignoreSubmodules': 'all', ...(used === gitDir ? {} : NO_UPKEEP) },
  );
}

/** Git clears and packs a repository only in its own Git folder. */
const NO_UPKEEP = { 'gc.auto': '0', 'maintenance.auto': 'false' };

/**
 * F-239-T02: `base` for NERV's git in a checkout, or in a worktree NERV made of one, that asks for no more than a read or
 * a temporary branch: unchanged when no coding job runs there or was interrupted, else with the good shared config.
 */
export function besideJobsGitEnv(dir: string, base: NodeJS.ProcessEnv = gitCommandEnv()): NodeJS.ProcessEnv {
  const dotGit = join(resolve(dir), '.git');
  const stat = lstatSync(dotGit, { throwIfNoEntry: false });
  let common = dotGit;
  let admin: string | undefined;
  if (stat?.isFile()) {
    const named = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
    admin = named && resolve(dir, named.trim());
    if (!admin || basename(dirname(admin)) !== 'worktrees' || !existsSync(admin)) return base;
    common = dirname(dirname(admin));
  } else if (!stat?.isDirectory()) return base;
  const good = goodGitFolder(common);
  if (!good) return base;
  return withGitConfig(
    { ...base, GIT_DIR: admin ?? good, GIT_COMMON_DIR: good, GIT_WORK_TREE: resolve(dir) },
    { 'core.fsmonitor': 'false', ...NO_UPKEEP },
  );
}

/**
 * F-239-T02: `base` for the lander, whose git works in the checkout and in worktrees it makes itself, for hours: only
 * where the shared config is read is named, so git still finds the folder it stands in.
 */
export function landerGitEnv(checkout: string, base: NodeJS.ProcessEnv, dataDir?: string): NodeJS.ProcessEnv {
  const gitDir = join(resolve(checkout), '.git');
  if (!lstatSync(gitDir, { throwIfNoEntry: false })?.isDirectory()) return base;
  mustBeDecided(gitDir);
  const good = goodGitFolder(gitDir, { dataDir });
  if (!good) return base;
  return withGitConfig({ ...base, GIT_COMMON_DIR: good }, { 'core.fsmonitor': 'false', ...NO_UPKEEP });
}

/**
 * B-409: the environment for git commands that write refs (the push's remote-tracking refs, the job branch's move).
 * Git's ref store follows a `commondir` file inside GIT_DIR even when GIT_COMMON_DIR is set, so a repository's own Git
 * folder holding one, which only a job could have written, is refused before git starts: the push reaches no remote.
 * `repositoryGitEnv` itself makes git refuse any other ref write there.
 */
export function refWriteGitEnv(repoPath: string, base?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = repositoryGitEnv(repoPath, base);
  mayWriteRefs(repoPath);
  return env;
}

/** B-436-T05: `refWriteGitEnv` without waiting for git's config reads on the event loop. */
export async function refWriteGitEnvAsync(repoPath: string, base?: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const env = await repositoryGitEnvAsync(repoPath, base);
  mayWriteRefs(repoPath);
  return env;
}

export function mayWriteRefs(repoPath: string): void {
  const gitDir = repositoryOwnGitDir(repoPath);
  if (lstatSync(join(gitDir, 'commondir'), { throwIfNoEntry: false }))
    throw new Error(
      `${gitDir} holds a commondir file, which git's ref store follows: NERV writes no ref in ${repoPath} until it is removed.`,
    );
  mustBeDecided(gitDir);
}

/** Adds git config entries after the `GIT_CONFIG_*` ones the environment already passes. */
export function withGitConfig(env: NodeJS.ProcessEnv, entries: Record<string, string>): NodeJS.ProcessEnv {
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  const config = Object.entries(entries).flatMap(([key, value], i) => [
    [`GIT_CONFIG_KEY_${count + i}`, key],
    [`GIT_CONFIG_VALUE_${count + i}`, value],
  ]);
  return { ...env, GIT_CONFIG_COUNT: String(count + Object.keys(entries).length), ...Object.fromEntries(config) };
}

/**
 * B-390: a coding job's Git folders, from the job layout alone (never from a `.git` file or `commondir` the job could
 * write): the repository's own `.git` folder, the job's registered admin folder in it, `worktrees/job-<id>`, and
 * (B-452-T03) its run folder, `nerv-runs/job-<id>`, which exists only while it runs (`openJobRun`); real paths.
 */
export function jobGitDirs(worktreePath: string): {
  repoPath: string;
  common: string;
  admin: string;
  run: string;
  branch: string;
} {
  const repoPath = jobRepoPath(resolve(worktreePath));
  const dotGit = join(repoPath, '.git');
  if (!lstatSync(dotGit, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(`${repoPath} has no .git folder: NERV runs git about a job only from a repository's own checkout.`);
  const common = realpathSync.native(dotGit);
  const admin = join(common, 'worktrees', basename(worktreePath));
  const run = join(common, 'nerv-runs', basename(worktreePath));
  return { repoPath, common, admin, run, branch: `coding/${basename(worktreePath).slice('job-'.length)}` };
}

/**
 * B-390, B-383: the one environment for git about a coding job's worktree (status, diff, ls-files, log, the WIP commit),
 * as on the push path (B-376): its Git folders are named outright, so a `.git` file or `commondir` the job wrote is not
 * followed; a repository that reads per-worktree config, which the job could write, is refused; no fsmonitor, hook,
 * signing or submodule runs; and only PATH and HOME come from NERV's environment. Run it with the worktree as the
 * working directory. B-452-T03: `GIT_DIR` is the registered admin folder, at the job's start commit while it runs.
 */
export function jobWorktreeGitEnv(worktreePath: string): NodeJS.ProcessEnv {
  const { repoPath } = jobGitDirs(worktreePath);
  return jobEnvFrom(worktreePath, repositoryGitEnv(repoPath, jobBase()));
}

/** B-436-T05: `jobWorktreeGitEnv` without waiting for git's config reads on the event loop. */
export async function jobWorktreeGitEnvAsync(worktreePath: string): Promise<NodeJS.ProcessEnv> {
  const { repoPath } = jobGitDirs(worktreePath);
  return jobEnvFrom(worktreePath, await repositoryGitEnvAsync(repoPath, jobBase()));
}

/** All that git about a job's worktree has of NERV's environment. */
export const jobBase = (): NodeJS.ProcessEnv => {
  const { PATH, HOME } = gitCommandEnv();
  return { PATH, HOME };
};

function jobEnvFrom(worktreePath: string, repoEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { repoPath, admin } = jobGitDirs(worktreePath);
  const gitdir = join(admin, 'gitdir');
  if (
    !lstatSync(admin, { throwIfNoEntry: false })?.isDirectory() ||
    !existsSync(gitdir) ||
    realpathSync.native(dirname(readFileSync(gitdir, 'utf8').trim())) !== realpathSync.native(worktreePath)
  )
    throw new Error(`${worktreePath} is not a worktree of ${repoPath}.`);
  return withGitConfig(
    { ...repoEnv, GIT_DIR: admin, GIT_WORK_TREE: resolve(worktreePath) },
    {
      'core.hooksPath': '/dev/null',
      'core.untrackedCache': 'false',
      'commit.gpgSign': 'false',
      'tag.gpgSign': 'false',
      'log.showSignature': 'false',
      'core.logAllRefUpdates': 'false',
    },
  );
}

/** What the short-lived Git folder of a job (`withOwnGitFolder`) leaves out, beside what each has for itself. */
const NOT_FOR_A_JOB = /^(?:index|hooks|worktrees)$/;

/**
 * F-239-T02: runs git for a job in a Git folder of NERV's own whose config is the good one (`goodSharedConfig`): another
 * job can change the shared file at any moment, also between a check and git's read of it. All else in it (objects, refs,
 * what a filter keeps there) is linked from the repository's folder, as git's own `git-new-workdir` did. The owner's own
 * git file holds as ever, filters too; no hook runs, nor what git starts on its own (fsmonitor, maintenance).
 * `worktree`: the job's, read with its registered index. `filters: false`: none runs, for a read that only names files.
 */
export async function withOwnGitFolder<T>(
  repoPath: string,
  options: { base?: NodeJS.ProcessEnv; worktree?: string; filters?: false; dataDir?: string | undefined },
  use: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const { GIT_COMMON_DIR: _c, ...repoEnv } = await repositoryGitEnvAsync(repoPath, options.base);
  // No coding agent runs on Windows, and links need a right there that the owner may not have.
  if (process.platform === 'win32') return use(options.worktree ? jobEnvFrom(options.worktree, repoEnv) : repoEnv);
  const common = realpathSync.native(join(repoPath, '.git'));
  const own = runScratch(common, 'git');
  try {
    linkGitFolder(common, own, NOT_FOR_A_JOB);
    writeFileSync(join(own, 'config'), movedConfig(goodSharedConfig(common, options.dataDir), common, own));
    writeFileSync(join(own, 'HEAD'), 'ref: refs/heads/nerv-none\n');
    let env: NodeJS.ProcessEnv = withGitConfig(
      { ...repoEnv, GIT_DIR: own },
      {
        'core.hooksPath': '/dev/null',
        ...NO_UPKEEP,
        'submodule.recurse': 'false',
        'fetch.recurseSubmodules': 'false',
      },
    );
    if (options.worktree) {
      const jobEnv = await jobWorktreeGitEnvAsync(options.worktree);
      const head = await execFileAsync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
        cwd: options.worktree,
        encoding: 'utf8',
        env: jobEnv,
      });
      writeFileSync(join(own, 'HEAD'), head.stdout);
      env = {
        ...jobEnvFrom(options.worktree, env),
        GIT_DIR: own,
        GIT_INDEX_FILE: join(jobGitDirs(options.worktree).admin, 'index'),
      };
    }
    if (options.filters === false) {
      const { stdout } = await execFileAsync('git', ['config', '--list', '--name-only', '-z'], {
        cwd: options.worktree ?? repoPath,
        encoding: 'utf8',
        env,
      });
      const names = stdout.split('\0').filter((key) => /^filter\./i.test(key));
      const off = [...new Set(names.map((key) => key.slice(0, key.lastIndexOf('.'))))];
      env = withGitConfig(
        env,
        Object.fromEntries(
          off.flatMap((f) => [
            ...['clean', 'smudge', 'process'].map((variable) => [`${f}.${variable}`, '']),
            [`${f}.required`, 'false'],
          ]),
        ),
      );
    }
    return await use(env);
  } finally {
    giveFolders(own, common);
    rmSync(own, { recursive: true, force: true });
  }
}
