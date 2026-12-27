import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { AgentUsage } from './coding-usage.ts';
import { shippedSteps } from './queues.ts';
import { killChild } from './kill-child.ts';
import {
  giveFolders,
  goodGitFolder,
  goodSharedConfig,
  inTurn,
  joinSharedConfig,
  linkGitFolder,
  movedConfig,
  replaceAdminFile,
  runScratch,
  type SharedConfigJob,
  undecidedConfig,
} from './shared-git-config.ts';
import { runRemoteGitAsync, runRemoteGitSync } from './remote-git.ts';
import { promisify } from 'node:util';
import {
  closeSync,
  constants,
  createReadStream,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  mkdirSync,
  mkdtempSync,
  opendirSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';

export interface AllowedCodingRepo {
  id: string;
  localPath: string;
  defaultBranch: string;
}

export interface CodingJobRequest {
  repoId: string;
  jobId: string;
  prompt: string;
  /** B-523-T01: the backlog step the job works on; its agent is told the procedure files the step triggers. */
  stepId?: string;
}

export interface CodingJobAgentOutput {
  testPassed: boolean;
  testSummary: string;
  tokens: number;
  costUsd: number;
  /** B-591-T02: the agent reported no tokens before a stop: `tokens` is 0 and says nothing. */
  tokensUnknown?: true;
  /** B-614: claude reported no cost: `costUsd` is 0 and says nothing. */
  costUnknown?: true;
  /** F-166-T27: what the agent reported as usage (Claude, Codex), one delta per report; none: nothing was reported. */
  usage?: AgentUsage[];
  /** F-090-T14: the agent stopped at its usage or session limit (Claude). */
  limit?: { sessionId: string; resetAt: number };
  /** B-582: the job's own use limit stopped it, as the runner's result says; never read from the agent's words. */
  reachedLimit?: true;
  /** F-268-T05: a budget below the job's own stopped or refused it: what was left of the day's credit, or a lane's or queue's cap. */
  cut?: 'day' | 'cap';
  /** B-387: the agent never started (the API-credit day cap refused it); the summary says why. */
  notStarted?: true;
  /** B-383: an API-credit run with no result: the reservation it left unsettled. */
  unsettledUsd?: number;
}

export type CodingJobAgentRunner = ((
  worktreePath: string,
  prompt: string,
  signal: AbortSignal,
  /** F-090-T10: the agent's output as it comes, for the live view. */
  onOutput?: (chunk: string) => void,
  /** F-216-T01: each message of the runner's own event stream (the Agent SDK's), for the job's typed actions. */
  onMessage?: (message: unknown) => void,
) => Promise<CodingJobAgentOutput>) & {
  /** B-387-T02: why the runner would refuse to start now (a cap, or B-556 a Windows base), asked before the worktree is made. */
  refusal?: () => string | undefined;
  /** F-268-T05: that refusal is the day's API credit. */
  outOfDayCredit?: () => boolean;
};

/** B-556: why no agent starts on a Windows base: they are stopped as a process group, which Windows does not have. */
export const NO_CODING_ON_WINDOWS = 'setup: coding jobs run on macOS and Linux bases, not Windows';

/** B-383: a runner failure that still knows what the run spent (an API-credit job counts it at the proxy). */
export class CodingAgentError extends Error {
  readonly spend: CodingJobResult['spend'];
  /** B-493-T06: what the agent of a finished run answered: kept apart, since NERV reads the cause from the message. */
  readonly answer: string | undefined;
  /** B-591-T02: the spend was read before a stop and may be incomplete. */
  readonly incomplete: boolean;
  constructor(message: string, spend: CodingJobResult['spend'], answer?: string, incomplete = false) {
    super(message);
    this.spend = spend;
    this.answer = answer;
    this.incomplete = incomplete;
  }
}

/** `error` with another message, keeping what the agent spent and answered. */
function withMessage(error: unknown, message: string): Error {
  return error instanceof CodingAgentError
    ? new CodingAgentError(message, error.spend, error.answer, error.incomplete)
    : new Error(message);
}

export interface CodingJobResult {
  status: 'completed' | 'cancelled' | 'failed' | 'not_started';
  repoId: string;
  worktreePath: string;
  branch: string;
  diffSummary: string;
  testResult: {
    passed: boolean;
    summary: string;
  };
  spend: {
    tokens: number;
    costUsd: number;
    /** B-591-T02: the agent reported no tokens before a stop: `tokens` is 0 and says nothing. */
    tokensUnknown?: true;
    /** B-614: claude reported no cost: `costUsd` is 0 and says nothing. */
    costUnknown?: true;
    /** B-383: the API-credit reservation a run with no result left in place (its cost is not known for sure). */
    unsettledUsd?: number;
    /** F-166-T27: the agent's usage deltas of this run; an error path carries none (unknown is never zero). */
    usage?: AgentUsage[];
  };
  limit?: { sessionId: string; resetAt: number };
  /** B-582: the job's own use limit stopped it: failed, its work kept on its branch. */
  reachedLimit?: true;
  /** F-268-T05: the day's API credit refused it, or cut it short. */
  dayCredit?: true;
  /** F-221-T01: a failed run's runner error (what the runner threw), apart from the agent's own summary. */
  error?: string;
  /** F-216-T10: what NERV did with the work a failed run left; the end of `testResult.summary`, as a text of its own. */
  leftover?: string;
}

export interface CodingJobPushRequest {
  worktreePath: string;
  branch: string;
  baseBranch: string;
  title: string;
  body?: string;
  remote?: string;
  /** B-376: the repository's own checkout; by default the one a coding job's worktree (`<repo>.worktrees/job-<id>`) belongs to. */
  repoPath?: string;
  /** F-191-T19: the commit the owner approved (the one the card's diff describes); only this commit is pushed. */
  head: string;
}

export type CodingJobPrOpener = (opts: {
  worktreePath: string;
  /** B-376: the repository's own checkout, where gh runs. */
  repoPath: string;
  branch: string;
  baseBranch: string;
  remote: string;
  title: string;
  body: string;
}) => string;

export interface CodingJobPushResult {
  branch: string;
  remote: string;
  prUrl: string;
  /** F-191-T19: the commit SHA pushed; the Ledger keeps it with the approved action, and landing binds to it. */
  head: string;
  /** F-191-T11: NERV's own commit on top of `head` that names the PR in its record: the PR's head from then on. */
  namedHead?: string;
  /** B-438-T02: the PR is open but its step's record does not name it yet; NERV keeps it and tries again. */
  unnamed?: { naming: PrNaming; error: string };
}

/** B-438-T02: what naming an opened PR in its step's record needs, kept so a failed naming can be tried again. */
export interface PrNaming {
  worktreePath: string;
  repoPath: string;
  baseBranch: string;
  branch: string;
  remote: string;
  head: string;
  prUrl: string;
}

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

/** B-196: what the owner reads when the GitHub CLI cannot be found. */
export const GH_MISSING =
  'The GitHub CLI (gh) is not installed or not found on this Mac, so the pull request could not be opened.';

/** B-436-T02 review: how long a `git push` and a `gh pr create` may take before NERV stops them. */
const PUSH_TIMEOUT_MS = 120_000;
const GH_TIMEOUT_MS = 60_000;
/** B-516-T02: the look for another PR of the step holds the nervous loop too, so it gives up soon. */
const OTHER_PR_TIMEOUT_MS = 10_000;

/** B-436-T02 review: a child process stopped at its time limit says so, naming the command and the limit. */
function timedOut(what: string, ms: number, e: unknown): unknown {
  return (e as { code?: string }).code === 'ETIMEDOUT'
    ? new Error(`${what} did not finish within ${ms / 1000} s; NERV stopped it.`)
    : e;
}

/** Opens the PR with the GitHub CLI; a missing `gh` is a plain setup message, never ENOENT (B-196). */
export function defaultPrOpener(
  opts: { repoPath: string; branch: string; baseBranch: string; title: string; body: string },
  dirs: readonly string[] = toolDirs(),
  timeoutMs = GH_TIMEOUT_MS,
): string {
  try {
    return execFileSync(
      'gh',
      ['pr', 'create', '--head', opts.branch, '--base', opts.baseBranch, '--title', opts.title, '--body', opts.body],
      {
        cwd: opts.repoPath,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: repositoryGitEnv(opts.repoPath, gitCommandEnv(process.env, dirs)),
        timeout: timeoutMs,
      },
    ).trim();
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') throw new Error(GH_MISSING);
    // B-436-T03: a second try after an unknown outcome: the branch has its PR already, and gh names it.
    const open = /already exists:\s*(https:\/\/\S+)/.exec(String((e as { stderr?: unknown }).stderr ?? ''))?.[1];
    if (open) return open;
    throw timedOut('gh pr create', timeoutMs, e);
  }
}

/** B-516-T02: whether a push's error says that another PR has the job's step (refuseStepInOtherPr): a retry says it again. */
export const inOtherPr = (error: string): boolean => /^PR #\d+ already has /.test(error);

/** The step a queue job's branch names (`coding/<id>-<8 hex>`), or undefined. */
export const branchStep = (branch: string) =>
  /^coding\/([a-z]+-\d+-t\d+)-[0-9a-f]{8}$/.exec(branch)?.[1]?.toUpperCase();

/**
 * B-516-T02: asks GitHub, just before a job's push, whether another PR has its step: open, or merged since the job
 * began (one the approved commit already holds was there at the start). A PR of records only does no step's work.
 * When GitHub does not answer the push goes on: a second PR costs less than a finished job that cannot be opened.
 */
function refuseStepInOtherPr(repoPath: string, branch: string, head: string): void {
  const step = branchStep(branch);
  if (!step) return;
  type Listed = {
    number: number;
    title: string;
    state: string;
    headRefName: string;
    mergeCommit: { oid: string } | null;
    files: { path: string }[];
  };
  let prs: Listed[];
  try {
    // A title by the record, since it may shorten its later IDs ("B-516-T01, T02"), or another job's branch of the step.
    const search = `"${step.replace(/-T\d+$/, '')}" in:title OR head:coding/${step.toLowerCase()}-`;
    prs = JSON.parse(
      execFileSync(
        'gh',
        [
          ...['pr', 'list', '--state', 'all', '--limit', '50', '--search', search],
          ...['--json', 'number,title,state,headRefName,mergeCommit,files'],
        ],
        {
          cwd: repoPath,
          stdio: ['ignore', 'pipe', 'pipe'],
          encoding: 'utf8',
          env: repositoryGitEnv(repoPath),
          timeout: OTHER_PR_TIMEOUT_MS,
        },
      ),
    ) as Listed[];
  } catch (e) {
    console.error(
      `${branch}: other PRs of ${step} not checked: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
    );
    return;
  }
  const atStart = (oid: string) => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', oid, head], {
        cwd: repoPath,
        stdio: 'ignore',
        env: repositoryGitEnv(repoPath),
      });
      return true;
    } catch {
      return false; // not in the job's history, or a commit this repository does not have yet
    }
  };
  const repo = basename(repoPath);
  const other = prs.find(
    (p) =>
      p.headRefName !== branch &&
      (p.state === 'OPEN' || (p.state === 'MERGED' && !(p.mergeCommit && atStart(p.mergeCommit.oid)))) &&
      !(p.files.length && p.files.every((f) => /^docs\/(work|archive)\//.test(f.path))) &&
      shippedSteps(
        [`${repo}:${step}`],
        [{ repo, ref: `PR #${p.number}`, text: `${p.title}\n${p.headRefName.toUpperCase()}` }],
      ).size > 0,
  );
  if (other)
    throw new Error(
      `PR #${other.number} already has ${step} (${other.state === 'OPEN' ? 'open' : 'merged'}): nothing was pushed and no PR was opened. This job's work stays on ${branch}.`,
    );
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
const NESTED_OUT = '--ignore-submodules=all';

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
  const undecided = undecidedConfig(gitDir);
  if (undecided) throw new Error(undecided);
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

function mayWriteRefs(repoPath: string): void {
  const gitDir = repositoryOwnGitDir(repoPath);
  if (lstatSync(join(gitDir, 'commondir'), { throwIfNoEntry: false }))
    throw new Error(
      `${gitDir} holds a commondir file, which git's ref store follows: NERV writes no ref in ${repoPath} until it is removed.`,
    );
  const undecided = undecidedConfig(gitDir);
  if (undecided) throw new Error(undecided);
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
const jobBase = (): NodeJS.ProcessEnv => {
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
async function withOwnGitFolder<T>(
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

/**
 * B-392, B-376: detaches the job's HEAD at `commit` with no reflog line, since the job can write its `logs/`: the HEAD
 * file is replaced (`replaceAdminFile`). A reftable repository, whose HEAD would be in the job's ref tables, is refused
 * (`repositoryGitEnv`).
 */
function pointJobHead(worktreePath: string, commit: string, checked = false): void {
  // Refuses a folder that is no job worktree of an accepted repository; B-436-T05: `checked` when the caller just did.
  if (!checked) jobWorktreeGitEnv(worktreePath);
  replaceAdminFile(jobGitDirs(worktreePath).admin, 'HEAD', `${commit}\n`);
}

/** Points a job worktree's `.git` file at `to` by renaming: a link the job left is replaced, never followed. */
function pointGitFile(worktreePath: string, to: string): void {
  const dotGit = join(worktreePath, '.git');
  const own = join(worktreePath, `.git.nerv-${randomBytes(8).toString('hex')}`);
  // A folder the job put there cannot be renamed over.
  if (lstatSync(dotGit, { throwIfNoEntry: false })?.isDirectory()) rmSync(dotGit, { recursive: true, force: true });
  writeFileSync(own, `gitdir: ${to}\n`, { flag: 'wx' });
  renameSync(own, dotGit);
}

/**
 * B-452-T03: git lists a repository's worktrees from `<common>/worktrees/` and reads each one's HEAD, index and log in a
 * fetch, a gc or a `rev-list --all`, so a running job's commit, whose objects are only in the job's private folder
 * (B-392), failed them all. For the run the job's HEAD, index, log and objects live in a run folder outside that list,
 * `<common>/nerv-runs/job-<id>/`, which the worktree's `.git` file names; the registered admin folder stays at `tip`, the
 * job's start commit, until `adoptJobCommits` has the job's objects in the repository. A run folder left by a stopped
 * service is dropped first: its files stay in the worktree as uncommitted work.
 */
function openJobRun(worktreePath: string, tip: string): void {
  const { admin, run } = jobGitDirs(worktreePath);
  closeJobRun(worktreePath);
  pointJobHead(worktreePath, tip, true);
  mkdirSync(dirname(run), { recursive: true });
  if (!lstatSync(dirname(run)).isDirectory()) throw new Error(`${dirname(run)} is not a folder.`);
  mkdirSync(run);
  mkdirSync(join(run, 'objects'));
  mkdirSync(join(run, 'logs'));
  writeFileSync(join(run, 'HEAD'), `${tip}\n`);
  writeFileSync(join(run, 'commondir'), '../..\n');
  if (existsSync(join(admin, 'index'))) copyIndex(admin, run);
  pointGitFile(worktreePath, run);
}

/** B-452-T03: points the worktree's `.git` file back at its registered admin folder and deletes the run folder. */
function closeJobRun(worktreePath: string): void {
  const { admin, run } = jobGitDirs(worktreePath);
  pointGitFile(worktreePath, admin);
  rmSync(run, { recursive: true, force: true }); // a link is removed, never followed
}

/** `closeJobRun` once the job has a result: what went wrong is told beside it, never thrown in its place. */
function closedJobRun(worktreePath: string): string {
  try {
    closeJobRun(worktreePath);
    return '';
  } catch (e) {
    return `NERV could not clean up the job's run folder (${e instanceof Error ? e.message : String(e)}); it tries again before the job's next run.`;
  }
}

/**
 * Copies one Git folder's index into another by renaming (`replaceAdminFile`). It keeps the file's time: git compares it
 * with a tracked file's to see an edit of the same size made in the second the index was written.
 */
function copyIndex(from: string, to: string): void {
  writeIndex(to, readJobFile(join(from, 'index'), MAX_INDEX_BYTES));
}

function writeIndex(to: string, { data, atime, mtime }: ReturnType<typeof readJobFile>): void {
  replaceAdminFile(to, 'index', data);
  utimesSync(join(to, 'index'), atime, mtime);
}

/** The bytes of changed files' names NERV reads of a running job, to compare them with another step's: some 20,000 files. */
const MAX_CHANGED_NAMES = 1024 * 1024;

/**
 * The most NERV reads of a job's HEAD (a commit ID), packed-refs (some 15,000 refs in a single-job folder that starts
 * with none) and index (some 500,000 files), so none fills its memory, and copies of one object or of all a run's
 * objects together, so they do not fill the disk.
 */
const MAX_HEAD_BYTES = 1024;
const MAX_PACKED_REFS_BYTES = 1024 * 1024;
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_OBJECT_BYTES = 1024 * 1024 * 1024;
const MAX_TOTAL_OBJECT_BYTES = 2 * 1024 * 1024 * 1024;

/** What a file takes of the disk at least: many tiny ones count too. */
const onDisk = (size: number) => Math.max(1, Math.ceil(size / 4096)) * 4096;

const hardLinkError = (path: string) =>
  new Error(`${path} has more than one link; NERV takes no hard link from the job's Git folder.`);

/** B-493-T13: how long NERV works on a lent Git folder before its other work has a turn. */
const PIECE_MS = 10;

/** Called between two small pieces of a long work: lets the event loop go round once `PIECE_MS` have passed. */
function pauses(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < PIECE_MS) return;
    await new Promise((done) => setImmediate(done));
    since = performance.now();
  };
}

/** What a folder holds, read in pieces: the job may have put any number of files there. */
async function listed(folder: string, pause: () => Promise<void>): Promise<Dirent[]> {
  const entries: Dirent[] = [];
  const open = opendirSync(folder);
  try {
    for (let entry; (entry = open.readSync()); await pause()) entries.push(entry);
  } finally {
    open.closeSync();
  }
  return entries;
}

/**
 * B-493-T14: git writes an object as `tmp_obj_*` (beside it, or in `objects/` for a large one), links it to its name and
 * deletes the first name; a git stopped in between leaves both. Those second names of `object` are deleted from the lent
 * folder, which goes after the run anyway, so the check for one link stays as strict on the open file (`copyJobFile`):
 * counting them instead would leave a moment in which a job's process could swap a name.
 */
async function dropGitLeftovers(
  folders: string[],
  object: { dev: number; ino: number },
  pause: () => Promise<void>,
): Promise<void> {
  for (const folder of folders)
    for (const { name } of await listed(folder, pause)) {
      await pause();
      if (!/^tmp_obj_[A-Za-z0-9]{6}$/.test(name)) continue;
      const { dev, ino } = lstatSync(join(folder, name));
      if (dev === object.dev && ino === object.ino) rmSync(join(folder, name));
    }
}

const tooManyObjectBytes = () =>
  new Error(`The job's objects are larger than ${MAX_TOTAL_OBJECT_BYTES} bytes together.`);

/** macOS: an open fails when any part of the path is a link (sys/fcntl.h; Node names no constant for it). */
const O_NOFOLLOW_ANY = 0x20000000;
/** Linux: an open that only names a folder, for the next step of a walk (Node names no constant for it). */
const O_PATH = 0x200000;

/**
 * B-493-T05: opens a file by its real path with no link followed anywhere in it, so a process the job left running that
 * swaps an entry, or a folder above it, for a link after a check gains nothing: `O_NOFOLLOW` alone guards only the last
 * name. Linux has no such flag, so each folder is opened from the one before it (`/proc/self/fd`). Never waits on a FIFO.
 * Elsewhere (Windows, where no coding agent runs) the open is a plain one.
 */
export function openNoLinks(path: string): number {
  const read = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
  if (process.platform === 'darwin') return openSync(path, read | O_NOFOLLOW_ANY);
  if (process.platform !== 'linux') return openSync(path, read | (constants.O_NOFOLLOW ?? 0));
  const names = path.split('/').filter(Boolean);
  const last = names.pop()!;
  const folder = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let at = openSync('/', folder);
  try {
    for (const name of names) {
      const next = openSync(`/proc/self/fd/${at}/${name}`, folder);
      closeSync(at);
      at = next;
    }
    return openSync(`/proc/self/fd/${at}/${last}`, read | constants.O_NOFOLLOW);
  } finally {
    closeSync(at);
  }
}

/**
 * Copies a plain file the job could have swapped (`openNoLinks`) to a new file, in pieces: an object can be large. It stops
 * at the size checked on the open file, so a file that keeps growing cannot hold NERV.
 */
async function copyJobFile(from: string, to: string, copied: number, pause: () => Promise<void>): Promise<number> {
  const source = openNoLinks(from);
  try {
    const stat = fstatSync(source);
    if (!stat.isFile()) throw new Error(`${from} is not a regular file.`);
    if (stat.nlink > 1) throw hardLinkError(from);
    if (stat.size > MAX_OBJECT_BYTES) throw new Error(`${from} is larger than ${MAX_OBJECT_BYTES} bytes.`);
    const total = copied + onDisk(stat.size);
    if (total > MAX_TOTAL_OBJECT_BYTES) throw tooManyObjectBytes();
    const target = openSync(to, 'wx', 0o444);
    try {
      const piece = Buffer.alloc(1024 * 1024);
      let left = stat.size;
      for (let n; (n = readSync(source, piece, 0, Math.min(piece.length, left), null)) > 0; left -= n) {
        writeFileSync(target, piece.subarray(0, n));
        await pause();
      }
    } finally {
      closeSync(target);
    }
    return total;
  } finally {
    closeSync(source);
  }
}

/**
 * A file the job could have replaced, read without following a link or waiting on a FIFO, and never past `max` bytes:
 * checked on the open file before the read, which stops at the size checked even if the file grows meanwhile.
 */
function readJobFile(path: string, max: number, singleLink = false): { data: Buffer; atime: Date; mtime: Date } {
  const fd = openNoLinks(path);
  try {
    const stat = fstatSync(fd);
    const { size, atime, mtime } = stat;
    if (!stat.isFile()) throw new Error(`${path} is not a regular file.`);
    if (singleLink && stat.nlink > 1) throw hardLinkError(path);
    if (size > max) throw new Error(`${path} is larger than ${max} bytes.`);
    const data = Buffer.alloc(size);
    let read = 0;
    for (let n = -1; n !== 0 && read < size; read += n) n = readSync(fd, data, read, size - read, null);
    return { data: data.subarray(0, read), atime, mtime };
  } finally {
    closeSync(fd);
  }
}

/**
 * B-493-T12: a full branch name as git allows it (git-check-ref-format), so its path stays inside refs/heads; at most
 * 255 bytes with `refs/heads/`, so 244 for the name. One that was no UTF-8 text is refused: read as text it could be
 * another branch's.
 */
const isBranchRef = (ref: string) =>
  Buffer.byteLength(ref) <= 255 &&
  /^refs\/heads\/[^\u0000-\u0020\u007f~^:?*[\\]+$/.test(ref) &&
  !/\.\.|@\{|\.$|\ufffd/.test(ref) &&
  !ref.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'));

/** A name the job wrote, for a message: printable and short. */
const shownRef = (ref: string) => {
  const text = [...ref.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '?')];
  return text.length > 100 ? `${text.slice(0, 100).join('')}…` : text.join('');
};

/** B-493-T11: the commit ID `packed-refs` records for `ref`, or `''` when the file or the ref is not there. */
function packedRef(gitDir: string, ref: string): string {
  const file = join(gitDir, 'packed-refs');
  if (!lstatSync(file, { throwIfNoEntry: false })) return '';
  let found = '';
  for (const line of readJobFile(file, MAX_PACKED_REFS_BYTES, true).data.toString('utf8').split('\n')) {
    if (!line || line.startsWith('#') || line.startsWith('^')) continue;
    const space = line.indexOf(' ');
    if (space > 0 && line.slice(space + 1) === ref) {
      if (found) return 'invalid';
      found = line.slice(0, space);
    }
  }
  return found;
}

/**
 * B-392: before a run, the job's HEAD is detached at its branch, in a run folder of its own (`openJobRun`), so a commit
 * in the job moves only the job's own HEAD and writes no shared ref (the sandbox lets it write none, `jobSandbox`).
 */
export function detachJobHead(worktreePath: string): void {
  const { repoPath, branch } = jobGitDirs(worktreePath);
  const tip = execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`], {
    cwd: repoPath,
    encoding: 'utf8',
    stdio: 'pipe',
    env: repositoryGitEnv(repoPath),
  }).trim();
  jobWorktreeGitEnv(worktreePath);
  openJobRun(worktreePath, tip);
}

/**
 * B-436-T05: `detachJobHead` for the nervous process, its git calls child processes the event loop does not wait for.
 */
export async function detachJobHeadAsync(worktreePath: string): Promise<void> {
  const { repoPath, admin, branch } = jobGitDirs(worktreePath);
  const tip = (
    await execFileAsync('git', ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`], {
      cwd: repoPath,
      encoding: 'utf8',
      env: await repositoryGitEnvAsync(repoPath),
    })
  ).stdout.trim();
  await jobWorktreeGitEnvAsync(worktreePath);
  // A job of a NERV before B-452-T03 that a stop interrupted left its HEAD, index and log at objects only this folder has.
  const before = join(admin, 'objects');
  if (existsSync(before)) {
    await restoreJobHead(worktreePath);
    rmSync(before, { recursive: true, force: true });
  }
  openJobRun(worktreePath, tip);
}

/**
 * F-232-T01, review of #2195: an agy job's Git folder of its own for one run. agy's sandbox lets a command write only
 * its workspace (never the `.git` in it) and the folders it is given with `--add-dir`, so the job gets a fresh folder
 * next to its worktree, `job-<id>.git`, with a shallow copy of its start commit, and the worktree's `.git` file names
 * it for the run. The repository's own Git folder (hooks, refs, objects) is neither read nor written by the job. NERV
 * never runs git in that folder after the run, since the job wrote its config and hooks: `giveBack` reads its HEAD and
 * loose objects as files, puts them in the job's run folder (`openJobRun`) for `adoptJobCommits` (B-392), with its index,
 * then deletes the folder and points the worktree's `.git` file at the run folder again. `giveBack(false)` takes nothing
 * and only does the last two (B-493-T06). B-493-T05: a process the job left running can still write the folder, so each
 * file is opened with no link followed anywhere in its path (`openNoLinks`). B-493-T13: the job decides how much there is
 * to check, copy and delete, so `giveBack` works in pieces and NERV's other work goes on meanwhile.
 */
export async function lendJobGitFolder(
  worktreePath: string,
): Promise<{ gitDir: string; giveBack: (take?: boolean) => Promise<void> }> {
  if (process.platform === 'win32')
    throw new Error('No Git folder is lent on Windows: a link in it could be followed.');
  // B-436-T05: every git call here is a child process the nervous event loop does not wait for.
  const worktree = realpathSync.native(worktreePath);
  const { repoPath, run } = jobGitDirs(worktree);
  const start = (
    await execFileAsync('git', ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], {
      cwd: worktree,
      encoding: 'utf8',
      env: await jobWorktreeGitEnvAsync(worktree),
    })
  ).stdout.trim();
  const gitDir = `${worktree}.git`;
  rmSync(gitDir, { recursive: true, force: true });
  const { PATH, HOME } = gitCommandEnv();
  const own = async (...args: string[]) =>
    (
      await execFileAsync('git', args, {
        cwd: worktree,
        encoding: 'utf8',
        env: { PATH, HOME, GIT_DIR: gitDir, GIT_WORK_TREE: worktree, GIT_CONFIG_NOSYSTEM: '1' },
      })
    ).stdout.trim();
  await execFileAsync('git', ['init', '-q', '--bare', '--template=', gitDir], { env: { PATH, HOME } });
  // Objects stay loose (adoptJobCommits takes no pack); the author is the repository's.
  const settings: Record<string, string> = { 'core.bare': 'false', 'gc.auto': '0', 'maintenance.auto': 'false' };
  const repoEnv = await repositoryGitEnvAsync(repoPath);
  for (const key of ['user.name', 'user.email']) {
    try {
      settings[key] = (await execFileAsync('git', ['config', key], { encoding: 'utf8', env: repoEnv })).stdout.trim();
    } catch {
      /* not set: the job's commit names its own author or fails */
    }
  }
  for (const [key, value] of Object.entries(settings)) await own('config', key, value);
  await own('fetch', '-q', '--no-tags', '--depth=1', pathToFileURL(repoPath).href, start);
  await own('update-ref', '--no-deref', 'HEAD', start);
  await own('read-tree', start);
  const packDir = join(gitDir, 'objects', 'pack');
  const startPacks = new Map(
    (existsSync(packDir) ? readdirSync(packDir) : []).map((name) => {
      const { ino, size } = lstatSync(join(packDir, name));
      return [name, { ino, size }];
    }),
  );
  pointGitFile(worktree, gitDir);
  const endLoan = async (take: boolean) => {
    const pause = pauses();
    const id = (p: string) =>
      // Only what git cuts off, too: a no-break space at the end is part of a branch name (review of #2603).
      lstatSync(p, { throwIfNoEntry: false })
        ? readJobFile(p, MAX_HEAD_BYTES, true)
            .data.toString('utf8')
            .replace(/[ \t\r\n]+$/, '')
        : '';
    const takeWork = async () => {
      // Review of #2195: NERV reads this folder with the owner's rights, so a link (to another repository's objects or
      // refs) or anything but plain folders and files (a FIFO would block the read) fails the run before any read.
      const folders = [gitDir];
      for (const dir of folders)
        for (const entry of await listed(dir, pause)) {
          await pause();
          const path = join(dir, entry.name);
          if (entry.isDirectory()) folders.push(path);
          else if (!entry.isFile())
            throw new Error(
              `${path} is ${entry.isSymbolicLink() ? 'a link' : 'not a plain file'}; NERV takes nothing from the job's Git folder.`,
            );
        }
      let head = id(join(gitDir, 'HEAD'));
      const named = head.startsWith('ref: ') ? head.slice('ref: '.length) : undefined;
      const ref = named && isBranchRef(named) ? named : undefined;
      if (ref) {
        const loose = join(gitDir, ref);
        // As git reads it: a folder there, which a deleted branch can leave, is no branch.
        const found = lstatSync(loose, { throwIfNoEntry: false });
        head = found && !found.isDirectory() ? id(loose) : packedRef(gitDir, ref);
      }
      if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
        throw new Error(
          ref && !head
            ? `The job's HEAD names ${shownRef(ref)}, which is in neither refs/heads nor packed-refs; its commits were not taken.`
            : named !== undefined && !ref
              ? `The job's HEAD names ${shownRef(named)}, which is not a branch name NERV can read; its commits were not taken.`
              : `The job's ${ref ? shownRef(ref) : 'HEAD'} does not hold a commit ID; its commits were not taken.`,
        );
      const objects = join(gitDir, 'objects');
      const packs = lstatSync(packDir, { throwIfNoEntry: false });
      if (packs && !packs.isDirectory())
        throw new Error(`${packDir} is not a folder; NERV takes nothing from the job's Git folder.`);
      // Not mtime: git updates an existing pack's time whenever a job writes an object the pack already holds.
      const newPack = (packs ? await listed(packDir, pause) : []).find(({ name }) => {
        // Git's own names only: what an interrupted repack left (tmp_pack_*) or an index of packs holds no commit.
        if (!/^pack-([0-9a-f]{40}|[0-9a-f]{64})\.pack$/.test(name)) return false;
        const was = startPacks.get(name);
        const now = lstatSync(join(packDir, name));
        return !was || !now.isFile() || now.ino !== was.ino || now.size !== was.size;
      });
      // B-493-T12: a job with no commit loses nothing, and a loose commit is taken; `takeJobCommits` then checks that every
      // object it needs came with it, so one that needs the pack is refused there.
      if (newPack && head !== start && !existsSync(join(objects, head.slice(0, 2), head.slice(2))))
        throw new Error(
          `The job's commits were not taken because they are in a pack (${join(packDir, newPack.name)}); the files stay in the worktree.`,
        );
      const toCopy: { dir: string; from: string; to: string }[] = [];
      let plannedBytes = 0;
      const there = lstatSync(objects, { throwIfNoEntry: false })?.isDirectory();
      for (const { name: dir } of there ? await listed(objects, pause) : []) {
        await pause();
        if (!/^[0-9a-f]{2}$/.test(dir) || !lstatSync(join(objects, dir)).isDirectory()) continue;
        for (const { name } of await listed(join(objects, dir), pause)) {
          await pause();
          if (!/^([0-9a-f]{38}|[0-9a-f]{62})$/.test(name)) continue;
          const from = join(objects, dir, name);
          const to = join(run, 'objects', dir, name);
          let stat = lstatSync(from);
          if (!stat.isFile() || existsSync(to)) continue;
          if (stat.nlink > 1) {
            await dropGitLeftovers([join(objects, dir), objects], stat, pause);
            stat = lstatSync(from);
          }
          if (stat.nlink > 1) throw hardLinkError(from);
          plannedBytes += onDisk(stat.size);
          if (plannedBytes > MAX_TOTAL_OBJECT_BYTES) throw tooManyObjectBytes();
          toCopy.push({ dir, from, to });
        }
      }
      // B-493-T14: read before any object is copied: `adoptJobCommits` takes what is in the run folder after a refusal too.
      const indexFile = join(gitDir, 'index');
      const index = lstatSync(indexFile, { throwIfNoEntry: false })?.isFile()
        ? readJobFile(indexFile, MAX_INDEX_BYTES, true)
        : undefined;
      let copiedBytes = 0;
      for (const { dir, from, to } of toCopy) {
        mkdirSync(join(run, 'objects', dir), { recursive: true });
        copiedBytes = await copyJobFile(from, to, copiedBytes, pause);
        await pause();
      }
      if (index) writeIndex(run, index);
      if (head !== start) replaceAdminFile(run, 'HEAD', `${head}\n`);
    };
    let failed: unknown;
    try {
      if (take) await takeWork();
    } catch (e) {
      failed = e;
    }
    // Each cleanup step runs whatever failed before it, and its error is added to the first one, never put in its place.
    const cleanup: string[] = [];
    for (const step of [
      () => pointGitFile(worktree, run),
      // By a process of its own; not Node's promised `rm`, which would follow a folder swapped for a link meanwhile.
      () => execFileAsync('/bin/rm', ['-rf', gitDir]),
    ])
      try {
        await step();
      } catch (e) {
        cleanup.push(e instanceof Error ? e.message : String(e));
      }
    if (cleanup.length) {
      const first = failed ? `${failed instanceof Error ? failed.message : String(failed)} ` : '';
      throw new Error(`${first}NERV could not clean up the job's own Git folder (${cleanup.join('; ')}).`);
    }
    if (failed) throw failed;
  };
  let given: Promise<void> | undefined;
  return { gitDir, giveBack: (take = true) => (given ??= endLoan(take)) };
}

const execFileAsync = promisify(execFile);

/** B-392: the longest NERV waits to take a job's objects; the import stops after it. */
const ADOPT_TIMEOUT_MS = 10 * 60_000;

/**
 * B-392: after a run, the objects the job wrote in its own folder (`jobGitEnv`) go into the repository through
 * `index-pack`, which names each object by its content, so a file the job named after another object cannot replace
 * it; then the job's branch moves to its detached HEAD, once every object that commit needs is in the repository. The
 * folder may hold only loose objects as regular files, and git's own empty pack and info folders (B-433); no FIFO, link,
 * pack or `info/alternates` the job put there;
 * anything else refuses the run's commits. The import runs as child processes with a time limit, never blocking NERV.
 * B-452: a refusal leaves the job's HEAD and index at its start commit (`restoreJobHead`), so no worktree HEAD names
 * an object the repository lacks, which fails every `git fetch` in it. B-452-T03: the registered HEAD and index move to
 * the job's only once its objects are in the repository, and the run folder is deleted either way. Returns what the
 * job's result must also say (its commits were lost, the cleanup failed), or an empty string.
 */
export async function adoptJobCommits(worktreePath: string): Promise<string> {
  const lines = (...parts: string[]) => parts.filter(Boolean).join(' ');
  let note: string;
  try {
    note = await withOwnGitFolder(jobGitDirs(worktreePath).repoPath, {}, (env) => takeJobCommits(worktreePath, env));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(lines(why, await restoreJobHead(worktreePath), closedJobRun(worktreePath)));
  }
  return lines(note, closedJobRun(worktreePath));
}

/**
 * B-452: detaches the job's HEAD at its branch, which did not move, resets its index there and drops its HEAD log, so
 * the job's commit is left only as the files in its worktree and nothing in the repository names its objects (a log
 * entry for one fails `fsck` and `gc`). The index is rewritten through git's lock file and the log removed without
 * following a link, never written through.
 */
async function restoreJobHead(worktreePath: string): Promise<string> {
  try {
    const { repoPath, admin, branch } = jobGitDirs(worktreePath);
    const tip = (
      await execFileAsync('git', ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`], {
        cwd: repoPath,
        encoding: 'utf8',
        env: await repositoryGitEnvAsync(repoPath),
      })
    ).stdout.trim();
    const jobEnv = await jobWorktreeGitEnvAsync(worktreePath);
    pointJobHead(worktreePath, tip, true);
    rmSync(join(admin, 'logs'), { recursive: true, force: true });
    await execFileAsync('git', ['read-tree', tip], { cwd: worktreePath, env: jobEnv });
    return `NERV put the job's HEAD back at its start commit ${tip}; its work stays uncommitted in ${worktreePath}`;
  } catch (e) {
    return `NERV could not put the job's HEAD back at its start commit (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`;
  }
}

async function takeJobCommits(worktreePath: string, gitEnv: NodeJS.ProcessEnv): Promise<string> {
  const { repoPath, admin, run: runDir, branch } = jobGitDirs(worktreePath);
  const folder = lstatSync(runDir, { throwIfNoEntry: false });
  if (!folder) {
    await restoreJobHead(worktreePath);
    return `The job's run folder ${runDir} is gone, and the commits it made, if there were some, are lost; their files stay uncommitted in ${worktreePath}.`;
  }
  if (!folder.isDirectory()) throw new Error(`${runDir} is not a folder: NERV takes nothing from it.`);
  const own = join(runDir, 'objects');
  mayWriteRefs(repoPath);
  const { GIT_OBJECT_DIRECTORY: _o, GIT_ALTERNATE_OBJECT_DIRECTORIES: _a, ...repoEnv } = gitEnv;
  const refuse = (what: string) => {
    throw new Error(`${own} holds ${what}: NERV takes only loose objects from a job's object folder.`);
  };
  const ids: string[] = [];
  const packs: string[] = [];
  const top = lstatSync(own, { throwIfNoEntry: false });
  if (top && !top.isDirectory()) refuse('no folder');
  for (const dir of top ? readdirSync(own) : []) {
    // B-433: git makes empty pack and info folders of its own; anything in them (a pack, alternates) is still refused.
    if ((dir === 'pack' || dir === 'info') && lstatSync(join(own, dir)).isDirectory()) {
      if (dir === 'pack') {
        // B-452-T02: a pack git wrote of the job's own objects is read through `index-pack` (below), which names each
        // object by its content; only regular pack files with git's own names are accepted, anything else is refused.
        for (const file of readdirSync(join(own, dir))) {
          if (
            !/^pack-([0-9a-f]{40}|[0-9a-f]{64})\.(pack|idx|rev)$/.test(file) ||
            !lstatSync(join(own, dir, file)).isFile()
          )
            refuse(`"${dir}/${file}", not a regular git pack file`);
          if (file.endsWith('.pack')) packs.push(join(own, dir, file));
        }
      } else if (readdirSync(join(own, dir)).length) refuse(`"${dir}" with files in it`);
      continue;
    }
    if (!/^[0-9a-f]{2}$/.test(dir) || !lstatSync(join(own, dir)).isDirectory()) refuse(`"${dir}"`);
    for (const file of readdirSync(join(own, dir))) {
      const kind = lstatSync(join(own, dir, file));
      if (!kind.isFile()) refuse(`"${dir}/${file}", not a regular file`);
      // git's own temporary files of a write that did not finish are left out.
      if (/^([0-9a-f]{38}|[0-9a-f]{62})$/.test(file)) ids.push(dir + file);
    }
  }
  const run = (args: string[], env: NodeJS.ProcessEnv) =>
    execFileAsync('git', args, { cwd: repoPath, env, timeout: ADOPT_TIMEOUT_MS });
  if (ids.length) {
    // pack-objects reads the listed objects (the repository's own copy first); index-pack names each by its content.
    const pack = spawn('git', ['pack-objects', '--stdout', '-q'], {
      cwd: repoPath,
      env: { ...repoEnv, GIT_ALTERNATE_OBJECT_DIRECTORIES: own },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: ADOPT_TIMEOUT_MS,
    });
    const failed = `NERV could not take the job's objects from ${own}.`;
    // B-586-T02: a git that could not start has no pid, may have no pipes and never close; the other one is ended.
    pack.on('error', () => undefined);
    const startIndex = () =>
      spawn('git', ['index-pack', '--stdin'], {
        cwd: repoPath,
        env: repoEnv,
        stdio: ['pipe', 'ignore', 'pipe'],
        timeout: ADOPT_TIMEOUT_MS,
      });
    let index: ReturnType<typeof startIndex>;
    try {
      index = startIndex();
    } catch (e) {
      // B-586-T03: some failures are thrown at once; pack-objects would wait for its names for ever.
      killChild(pack);
      throw new Error(failed, { cause: e });
    }
    index.on('error', () => undefined);
    if (pack.pid === undefined || index.pid === undefined) {
      killChild(pack);
      killChild(index);
      throw new Error(failed);
    }
    // B-586: either can end before it read all of this (EPIPE); how they ended says what went wrong. Once index-pack
    // ended, pack-objects would wait to write for ever, so its output is closed too.
    index.stdin.on('error', () => undefined).on('close', () => pack.stdout.destroy());
    pack.stdout.pipe(index.stdin);
    pack.stdin.on('error', () => undefined).end(ids.join('\n') + '\n');
    const exit = (p: typeof pack | typeof index) => new Promise<number | null>((r) => p.on('close', r));
    const [packed, indexed] = await Promise.all([exit(pack), exit(index)]);
    if (packed !== 0 || indexed !== 0) throw new Error(failed);
  }
  for (const file of packs) {
    // B-452-T02: the pack's bytes go through `index-pack --stdin` in the repository, never git's own pack reader on a
    // file the job wrote; opened with no link followed (`openNoLinks`), and read only if still a regular file.
    const fd = openNoLinks(file);
    try {
      if (!fstatSync(fd).isFile()) refuse(`"${file}", not a regular file`);
      const index = spawn('git', ['index-pack', '--stdin'], {
        cwd: repoPath,
        env: repoEnv,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: ADOPT_TIMEOUT_MS,
      });
      const failed = `NERV could not take the job's objects from the pack ${file}.`;
      index.on('error', () => undefined);
      if (index.pid === undefined) throw new Error(failed);
      createReadStream('', { fd, autoClose: false }).pipe(index.stdin);
      index.stdin.on('error', () => undefined);
      const code = await new Promise<number | null>((r) => index.on('close', r));
      if (code !== 0) throw new Error(failed);
    } finally {
      closeSync(fd);
    }
  }
  // The run folder's HEAD is read as a file: git never runs in a folder the job wrote. One that names a branch (main,
  // another job's) would give the job's branch commits the job did not make.
  const named = readJobFile(join(runDir, 'HEAD'), MAX_HEAD_BYTES).data.toString('utf8').trim();
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(named))
    throw new Error(
      `${worktreePath}: the job's HEAD names a branch, not its own commit; NERV does not move ${branch}.`,
    );
  let head: string;
  try {
    head = (await run(['rev-parse', '--verify', '--end-of-options', `${named}^{commit}`], repoEnv)).stdout.trim();
    await run(['rev-list', '--objects', '--quiet', head, '--not', '--branches', '--tags', '--remotes'], repoEnv);
  } catch (e) {
    const { stderr, message, killed, signal } = e as Error & { stderr?: string; killed?: boolean; signal?: string };
    const said = stderr?.trim().split('\n')[0] ?? '';
    const why = killed
      ? `Git did not end in ${ADOPT_TIMEOUT_MS / 60_000} minutes`
      : said || (signal ? `Git was ended by ${signal}` : message.split('\n')[0]);
    const missing =
      !killed && /missing|bad object|bad tree|unable to read|could not (parse|read)|needed a single/i.test(said);
    throw new Error(
      `The job's commits were not taken: Git could not check that all they need is there (${why}).${missing ? ' An object can be missing when the job left it only in a pack.' : ''}`,
      { cause: e },
    );
  }
  const made = await run(['rev-list', '-n1', head, '--not', '--branches', '--tags', '--remotes'], repoEnv);
  // The registered folder moves before the branch: a stop in between leaves the commit's changes staged, not reverted.
  const note = await takeJobIndex(worktreePath, head, repoEnv);
  pointJobHead(worktreePath, head, true);
  // Its log holds nothing NERV wrote, and names a commit the repository lacks if the job reached it (no sandbox).
  rmSync(join(admin, 'logs'), { recursive: true, force: true });
  // tools/worktree-sweep.mjs reads two logs: a `commit:` entry in the branch's tells that the job made commits, so its
  // worktree goes once they are on main; the last HEAD move tells how long the worktree is idle. That one comes last: a
  // stop before it leaves a worktree the sweep counts as active and keeps.
  const message = made.stdout.trim() ? "commit: taken from the job's run" : 'reset: the run made no commit';
  await run(['update-ref', '-m', message, `refs/heads/${branch}`, head], repoEnv);
  mkdirSync(join(admin, 'logs'));
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(
    join(admin, 'logs', 'HEAD'),
    `${head} ${head} NERV <nerv@localhost> ${now} +0000\treset: the run ended\n`,
    { flag: 'wx' },
  );
  return note;
}

/**
 * B-452-T03: what the job staged goes into the registered index, whose entries every fetch and gc of the repository may
 * read, so only when the repository has each object it names: `write-tree` checks them, told to ignore the index's own
 * cache of trees, which the job wrote and git otherwise trusts (review of #2365). The registered index is made new from
 * that tree, so nothing else of the job's index reaches it. When the check fails, or git does not know the option, the
 * index is `head`'s, and the note returned says so. A small index can name far more than it holds (version 4 shortens
 * names), so the rebuilt one is measured before it is read; `head`'s own over the limit refuses the run's commits.
 */
async function takeJobIndex(worktreePath: string, head: string, repoEnv: NodeJS.ProcessEnv): Promise<string> {
  const { repoPath, admin, run } = jobGitDirs(worktreePath);
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-index-'));
  try {
    const index = join(scratch, 'index');
    const env = { ...repoEnv, GIT_INDEX_FILE: index };
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: repoPath, env, timeout: ADOPT_TIMEOUT_MS })).stdout.trim();
    const rebuild = async (tree: string) => {
      rmSync(index, { force: true });
      await git('read-tree', tree);
      if (statSync(index).size > MAX_INDEX_BYTES)
        throw new Error(`The index of ${tree} is larger than ${MAX_INDEX_BYTES} bytes.`);
    };
    let note = '';
    try {
      writeFileSync(index, readJobFile(join(run, 'index'), MAX_INDEX_BYTES).data);
      await rebuild(await git('write-tree', '--ignore-cache-tree'));
    } catch (e) {
      const { stderr, message } = e as Error & { stderr?: string };
      note = `NERV did not take what the job staged but did not commit (${(stderr || message).trim().split('\n')[0]}): only what is also a file in ${worktreePath} is kept, the rest is lost.`;
      await rebuild(head);
    }
    replaceAdminFile(admin, 'index', readFileSync(index));
    return note;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Pushes a coding-job branch to the configured remote and opens a pull request, returning the PR URL (F-084-T03).
 * Must only be invoked behind an approved Orange (`write-external`) action gate.
 */
export function pushBranchAndOpenPr(
  request: CodingJobPushRequest,
  opener: CodingJobPrOpener = defaultPrOpener,
  pushTimeoutMs = PUSH_TIMEOUT_MS,
): CodingJobPushResult {
  const worktreePath = resolve(request.worktreePath);
  const remote = request.remote?.trim() || 'origin';
  const branch = request.branch.trim();
  const baseBranch = request.baseBranch.trim();
  const title = request.title.trim();
  const body = request.body?.trim() ?? '';
  if (!branch || !baseBranch || !title) {
    throw new Error('branch, baseBranch, and title are required to push and open a PR.');
  }
  const repoPath = resolve(request.repoPath ?? jobRepoPath(worktreePath));
  const head = request.head.trim();
  // B-412-T02: a SHA-256 repository's commit IDs are 64 characters.
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
    throw new Error('head must be the commit the card approves: a 40-character SHA-1 or 64-character SHA-256 ID.');
  // F-191-T19: the branch must still be at the approved commit: newer commits were never on the owner's card. B-376:
  // read in the repository's own checkout, like the push.
  const now = execFileSync('git', ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], {
    cwd: repoPath,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: repositoryGitEnv(repoPath),
  }).trim();
  if (now !== head)
    throw new Error(
      `${branch} moved past the approved commit ${head.slice(0, 8)} (now ${now.slice(0, 8)}): nothing was pushed. Open a new PR card for the newer commits.`,
    );
  refuseStepInOtherPr(repoPath, branch, head);
  // B-376: pushed from the repository's own checkout, never from the job's worktree. F-191-T19: the approved SHA itself,
  // not the branch name; with a SHA source `-u` would set no upstream, so none is asked.
  // B-436-T02 review: a push that never ends is stopped at its limit (B-436-T03 moves it off the event loop).
  try {
    runRemoteGitSync(['push', remote, `${head}:refs/heads/${branch}`], {
      cwd: repoPath,
      env: refWriteGitEnv(repoPath),
      timeoutMs: pushTimeoutMs,
    });
  } catch (e) {
    throw timedOut('git push', pushTimeoutMs, e);
  }
  try {
    const prUrl = opener({ worktreePath, repoPath, branch, baseBranch, remote, title, body }).trim();
    if (!prUrl) {
      throw new Error('PR opener did not return a pull request URL.');
    }
    // B-467-T04: the PR is open; naming it in the step's record never undoes it. B-438-T02: one try here, no waits; a
    // naming that fails comes back with the PR, and the PR poller tries again (nameOpenedPrAsync).
    const naming: PrNaming = { worktreePath, repoPath, baseBranch, branch, remote, head, prUrl };
    let namedHead: string | undefined;
    try {
      const prepared = preparePrNaming(naming);
      if (prepared) {
        try {
          runRemoteGitSync(prepared.push, { cwd: repoPath, env: refWriteGitEnv(repoPath), timeoutMs: pushTimeoutMs });
        } catch (e) {
          throw timedOut('git push', pushTimeoutMs, e);
        }
        namedHead = prepared.finish();
      }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`PR not named in its step's record: ${error}`);
      return { branch, remote, prUrl, head, unnamed: { naming, error } };
    }
    return { branch, remote, prUrl, head, ...(namedHead ? { namedHead } : {}) };
  } catch (e) {
    // B-312: no PR names the pushed branch: delete it from the remote too, then report the opener's error. B-376: from
    // the repository's own checkout, like the push.
    try {
      runRemoteGitSync(['push', remote, '--delete', branch], {
        cwd: repoPath,
        env: refWriteGitEnv(repoPath),
        timeoutMs: pushTimeoutMs,
      });
    } catch {
      // The opener's error is the one to report; a branch left behind is what happened before.
    }
    throw e;
  }
}

/**
 * B-438-T02: a naming push that failed on the network (TLS, DNS, a reset, a dropped connection), which a later try
 * may get through. Not a refusal (401, 403, a rejected push) and not NERV's own time limit.
 */
export function transientPushError(message: string): boolean {
  if (/returned error: 40[13]|Authentication failed|Permission denied|did not finish within/i.test(message))
    return false;
  return /SSL|TLS|Could not resolve host|Failed to connect|Connection (?:reset|refused|timed out)|early EOF|RPC failed|remote end hung up|Empty reply/i.test(
    message,
  );
}

/**
 * B-438-T02: the PR poller's try at naming a PR NERV could not name when it opened it: the same commit as the first
 * try (preparePrNaming), pushed as an asynchronous child process, so the nervous event loop is never held. Returns
 * the commit, or null when there is nothing to name.
 */
export async function nameOpenedPrAsync(naming: PrNaming, pushTimeoutMs = PUSH_TIMEOUT_MS): Promise<string | null> {
  const prepared = preparePrNaming(naming);
  if (!prepared) return null;
  const repoPath = resolve(naming.repoPath);
  const r = await runRemoteGitAsync(prepared.push, {
    cwd: repoPath,
    env: refWriteGitEnv(repoPath),
    timeoutMs: pushTimeoutMs,
  });
  if (r.timedOut) throw new Error(`git push did not finish within ${pushTimeoutMs / 1000} s; NERV stopped it.`);
  if (r.status !== 0) throw new Error(`git push failed: ${r.spawnError ?? r.err.trim()}`);
  return prepared.finish();
}

/**
 * B-467-T04: a PR must be named in the records it changes before its checks finish (`check:pr-record`), and only NERV
 * knows its number once it opens it. NERV adds `{ pr, note }` to the `prs` of the job's own step
 * (`docs/work/tasks/<ID>.json`, the ID read from a queue job's branch `coding/<id>-<8 hex>`), whatever its status;
 * a branch that names no step falls back to the one task file the pushed head changes and marks `implemented` (none
 * when several). B-464-T02: the owner-check steps the branch adds or changes that wait on the job's step are named in
 * the same commit. It is one more commit on top of the approved one, pushed as a fast-forward; the local branch, and
 * the job worktree or checkout standing at the approved commit, move to it, files and index included, so a later run
 * there does not undo it. The commit is built from the pushed tree with a temporary index, in the repository's own
 * checkout, so no job-written file is read or run. Returns the push to run and `finish`, which moves the branch and
 * worktree once the push succeeded and returns the commit; null when the step already names the PR, there is no step
 * to name it in, or the URL holds no PR number. B-438-T02: the caller pushes, so the PR poller can push asynchronously.
 */
function preparePrNaming(naming: PrNaming): { push: string[]; finish: () => string } | null {
  const request = naming;
  const prUrl = naming.prUrl;
  const pr = Number(/\/pull\/(\d+)\/?$/.exec(prUrl.trim())?.[1]);
  if (!Number.isInteger(pr) || pr < 1) return null;
  const repoPath = resolve(request.repoPath ?? jobRepoPath(resolve(request.worktreePath)));
  const { head, remote } = naming;
  const branch = request.branch.trim();
  const step = branchStep(branch);
  const changedTasks = (pushedFiles(request, naming) ?? []).filter((f) => /^docs\/work\/tasks\/[^/]+\.json$/.test(f));
  // B-464-T02: the owner-check steps the job left for its step (B-464-T01) are named with it.
  const tasks = step ? [...new Set([`docs/work/tasks/${step}.json`, ...changedTasks])] : changedTasks;
  let env = refWriteGitEnv(repoPath);
  const git = (args: string[], extra: NodeJS.ProcessEnv = {}, input?: string, timeout = ADOPT_TIMEOUT_MS) =>
    execFileSync('git', args, {
      cwd: repoPath,
      stdio: ['pipe', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...env, ...extra },
      timeout,
      ...(input === undefined ? {} : { input }),
    }).trim();
  const named = new Map<string, string>();
  for (const file of tasks) {
    let task: { id?: unknown; status?: unknown; prs?: unknown; category?: unknown; dependsOn?: unknown };
    try {
      task = JSON.parse(git(['show', `${head}:${file}`])) as typeof task;
    } catch {
      continue;
    }
    const ownerCheck =
      step !== undefined &&
      task.category === 'owner-check' &&
      Array.isArray(task.dependsOn) &&
      task.dependsOn.includes(step);
    if (step ? task.id !== step && !ownerCheck : task.status !== 'implemented') continue;
    const prs = Array.isArray(task.prs) ? (task.prs as { pr?: unknown }[]) : [];
    if (prs.some((p) => p?.pr === pr)) continue;
    named.set(file, JSON.stringify({ ...task, prs: [...prs, { pr, note: 'opened by NERV' }] }, null, 2) + '\n');
  }
  if (step ? named.size < 1 : named.size !== 1) return null;
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-name-pr-'));
  let commit: string;
  try {
    const index = { GIT_INDEX_FILE: join(scratch, 'index') };
    git(['read-tree', head], index);
    for (const [file, text] of named) {
      const blob = git(['hash-object', '-w', '--stdin'], index, text);
      git(['update-index', '--cacheinfo', `100644,${blob},${file}`], index);
    }
    const tree = git(['write-tree'], index);
    const email = 'nerv@users.noreply.invalid';
    // B-438-T02: dated as the approved commit, so a later try builds the same commit: a push that reached the remote
    // before its connection failed is then up to date, not refused.
    const date = `@${git(['show', '-s', '--format=%ct', head])} +0000`;
    commit = git(['commit-tree', tree, '-p', head, '-m', `Name PR #${pr} in its step's record (NERV)`], {
      GIT_AUTHOR_NAME: 'NERV',
      GIT_AUTHOR_EMAIL: email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'NERV',
      GIT_COMMITTER_EMAIL: email,
      GIT_COMMITTER_DATE: date,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const finish = (): string => {
    env = refWriteGitEnv(repoPath); // a job may have begun during the push
    // The checkout that has the branch checked out gets the commit's files first (a two-tree merge: refused, and
    // nothing moved, when a local change touches the step's file), then the branch moves.
    let checkedOut = '';
    try {
      checkedOut = git(['symbolic-ref', '-q', 'HEAD']);
    } catch {
      // A detached HEAD: no checkout of the branch here.
    }
    if (checkedOut === `refs/heads/${branch}`) git(['read-tree', '-m', '-u', head, commit]);
    git(['update-ref', `refs/heads/${branch}`, commit, head]);
    // A job worktree is detached at the approved commit (B-392): its files and HEAD move the same way.
    const worktreePath = resolve(request.worktreePath);
    if (worktreePath !== repoPath) {
      try {
        const jobEnv = jobWorktreeGitEnv(worktreePath);
        const jobGit = (args: string[]) =>
          execFileSync('git', args, { cwd: worktreePath, stdio: 'pipe', encoding: 'utf8', env: jobEnv }).trim();
        if (jobGit(['rev-parse', '--verify', 'HEAD^{commit}']) === head) {
          jobGit(['read-tree', '-m', '-u', head, commit]);
          pointJobHead(worktreePath, commit);
        }
      } catch (e) {
        console.error(
          `PR #${pr} named in ${commit.slice(0, 8)}, but ${worktreePath} stays at ${head.slice(0, 8)}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    return commit;
  };
  return { push: ['push', remote, `${commit}:refs/heads/${branch}`], finish };
}

/**
 * B-493-T16: whether a path is, or is in, a folder agy reads hooks and plugins from, which it runs outside its sandbox: in
 * any folder, and in any letter case (macOS takes them for one name, also with a long s).
 */
export const isAgyFolder = (path: string): boolean => /(^|\/)[._]agents?(\/|$)/iu.test(path);

/** B-447-T08: documents for people, which the harness lists only because it gave their first version: no guard, no rule. */
const HARNESS_DOCUMENTS = new Set(['README.md', 'docs/STYLE-GUIDE.md', 'docs/DESIGN.md']);

/**
 * B-447-T01: the guard and harness files a push may not change under a queue's standing approval: anything in
 * `.github/`, `.harness.json`, `.claude/settings.json` (where the guard's agent adapter is wired), agy's folders
 * (`isAgyFolder`) and every file the
 * base's `.harness.json` lists as copied, forked or adapted (the guard among them), HARNESS_DOCUMENTS aside. `harness` is that file's text, or
 * null when the base has none.
 */
export function protectedPushFiles(files: readonly string[], harness: string | null): string[] {
  const listed = new Set<string>();
  if (harness !== null) {
    const parsed = JSON.parse(harness) as Record<string, unknown>;
    for (const key of ['copied', 'forked', 'adapted']) {
      const v = parsed[key];
      const paths = Array.isArray(v) ? v : v && typeof v === 'object' ? Object.keys(v) : [];
      for (const p of paths) if (typeof p === 'string' && !HARNESS_DOCUMENTS.has(p)) listed.add(p);
    }
  }
  return files.filter(
    (f) =>
      f.startsWith('.github/') ||
      f === '.harness.json' ||
      f === '.claude/settings.json' ||
      isAgyFolder(f) ||
      listed.has(f),
  );
}

/**
 * B-447-T01: why a coding job's push may not go out under a standing approval, or null when it may. The job writes the
 * repository's Git folder (refs included), so nothing local is trusted: the base is the remote's own branch tip, read
 * with `git ls-remote` (fetched when missing, no ref written), and the files are the trees' difference between that tip
 * and the approved head, renames split into both paths, replace refs ignored. Any failure to read them asks too.
 */
export function standingPushRefusal(
  request: Pick<CodingJobPushRequest, 'worktreePath' | 'baseBranch' | 'head' | 'remote'>,
  timeoutMs = PUSH_TIMEOUT_MS,
): string | null {
  const prefix = 'Not covered by the standing approval:';
  try {
    const repoPath = jobRepoPath(resolve(request.worktreePath));
    const env = { ...repositoryGitEnv(repoPath), GIT_NO_REPLACE_OBJECTS: '1' };
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repoPath,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env,
        timeout: timeoutMs,
      });
    // B-447-T07: the calls that reach the remote run in a process tree stopped whole at the limit: a timeout that kills
    // only git leaves its transport (ssh, upload-pack) running.
    const remoteGit = (...args: string[]) =>
      runRemoteGitSync(args, { cwd: repoPath, env, timeoutMs, encoding: 'utf8' });
    const remote = request.remote?.trim() || 'origin';
    const ref = `refs/heads/${request.baseBranch.trim()}`;
    const tip = remoteGit('ls-remote', '--', remote, ref)
      .split('\n')
      .map((l) => l.split('\t'))
      .find((p) => p[1] === ref)?.[0];
    if (!tip || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(tip)) throw new Error('no base branch on the remote');
    const has = () => {
      try {
        git('cat-file', '-e', `${tip}^{commit}`);
        return true;
      } catch {
        return false;
      }
    };
    if (!has()) remoteGit('fetch', '--quiet', '--no-write-fetch-head', '--refmap=', '--', remote, ref);
    if (!has()) throw new Error('the base commit is missing');
    const files = git('diff', ...SUBMODULES_TOO, '--no-renames', '--name-only', '-z', tip, request.head.trim(), '--')
      .split('\0')
      .filter(Boolean);
    let harness: string | null;
    try {
      harness = git('show', `${tip}:.harness.json`);
    } catch {
      harness = null; // the base keeps no .harness.json
    }
    const hit = protectedPushFiles(files, harness);
    if (!hit.length) return null;
    const shown = hit.slice(0, 5).join(', ') + (hit.length > 5 ? ` and ${hit.length - 5} more` : '');
    return `${prefix} it changes guard or harness files (${shown}).`;
  } catch {
    return `${prefix} the files it changes could not be checked.`;
  }
}

/**
 * F-241-T01: the files a pushed head changes against its base branch (the remote's copy, else the local branch), read in
 * the repository's own checkout like the push; null when git cannot list them.
 */
export function pushedFiles(
  request: Pick<CodingJobPushRequest, 'worktreePath' | 'repoPath' | 'baseBranch'>,
  pushed: Pick<CodingJobPushResult, 'remote' | 'head'>,
): string[] | null {
  const repoPath = resolve(request.repoPath ?? jobRepoPath(resolve(request.worktreePath)));
  const base = request.baseBranch.trim();
  for (const ref of [`refs/remotes/${pushed.remote}/${base}`, `refs/heads/${base}`]) {
    try {
      return execFileSync('git', ['diff', ...SUBMODULES_TOO, '--name-only', '-z', `${ref}...${pushed.head}`, '--'], {
        cwd: repoPath,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: repositoryGitEnv(repoPath),
      })
        .split('\0')
        .filter(Boolean);
    } catch {
      // That base is not here; try the next.
    }
  }
  return null;
}

/** F-191-T19: the commit a branch points at now. */
export function branchHead(worktreePath: string, branch: string): string {
  return execFileSync('git', ['-C', worktreePath, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: besideJobsGitEnv(worktreePath),
  }).trim();
}

/**
 * F-239-T02: the files a job has changed so far, committed or not, against the commit its branch left the default branch
 * at; none while its worktree is still being made. Read as NERV's other git about a job's worktree, and written nowhere.
 * `many` when their names are over `MAX_CHANGED_NAMES`: the job may have changed any file.
 */
export async function jobChangedFiles(repo: AllowedCodingRepo, jobId: string): Promise<string[] | 'many'> {
  const repoPath = resolve(repo.localPath);
  const worktreePath = join(dirname(repoPath), `${basename(repoPath)}.worktrees`, `job-${jobId}`);
  if (!existsSync(worktreePath)) return [];
  const start = await jobStartCommit(repoPath, `coding/${jobId}`, repo.defaultBranch);
  if (!start) throw new Error(`the start commit of ${jobId} cannot be read`);
  return withOwnGitFolder(repoPath, { base: jobBase(), worktree: worktreePath, filters: false }, async (env) => {
    const files = new Set<string>();
    for (const args of [
      ['--no-optional-locks', 'diff', NESTED_OUT, '--name-only', '--no-renames', '--no-ext-diff', '-z', start],
      ['ls-files', '--others', '--exclude-standard', '-z'],
    ]) {
      const maxBuffer = MAX_CHANGED_NAMES;
      const read = await execFileAsync('git', args, { cwd: worktreePath, encoding: 'utf8', env, maxBuffer }).catch(
        (e: { code?: unknown }) => {
          if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return null;
          throw e;
        },
      );
      if (!read) return 'many';
      for (const file of read.stdout.split('\0')) if (file) files.add(file);
    }
    return [...files];
  });
}

async function summarizeWorktreeDiff(worktreePath: string): Promise<string> {
  try {
    const { repoPath } = jobGitDirs(worktreePath);
    return await withOwnGitFolder(repoPath, { base: jobBase(), worktree: worktreePath }, async (env) => {
      const run = async (...args: string[]) =>
        (await execFileAsync('git', args, { cwd: worktreePath, encoding: 'utf8', env })).stdout.trim();
      return (
        [await run('diff', NESTED_OUT, '--stat'), await run('status', NESTED_OUT, '--short')]
          .filter(Boolean)
          .join('\n') || '(no changes)'
      );
    });
  } catch (e) {
    // B-392: after NERV refused a job's commits, its index may name objects the repository does not have.
    return `(no diff summary: ${e instanceof Error ? e.message.split('\n')[0] : String(e)})`;
  }
}

/** F-128-T01: the model route a coding job would run on: its context window, and its token counter when it has one. */
export interface CodingRoute {
  contextTokens: number;
  countTokens?: (text: string) => number;
}

/** Working headroom a coding step keeps above its instructions and task, and the smallest window a coding job takes. */
export const CODING_HEADROOM_TOKENS = 16_384;
export const CODING_MIN_CONTEXT_TOKENS = 32_768;

/**
 * The instruction files a coding step loads (coding-job contract, section 4): the always-loaded rules and the
 * procedures every coding step triggers (it starts a session, claims its step, runs the checks and opens a PR).
 * Missing files count 0.
 */
export const CODING_INSTRUCTION_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'docs/agents/session-start.md',
  'docs/agents/pull-requests.md',
  'docs/agents/verification.md',
  'docs/agents/claims.md',
] as const;

/** B-523-T01: the most procedure files a step job is told to read. */
const PROCEDURES_MAX = 6;

/**
 * B-523-T01: AGENTS.md as committed at the start of each running job, by worktree (null: none, or not a regular file).
 * A job's rules are read there, never from the worktree the job edits, so a rerun cannot rewrite the rules it gets.
 */
const startAgentsMd = new Map<string, string | null>();

/** B-523-T01: AGENTS.md at the start of the job running in `worktree`; undefined when no job runs there. */
export function jobStartAgentsMd(worktree: string): string | null | undefined {
  return startAgentsMd.get(resolve(worktree));
}

/** B-523-T01: git in the repository's own checkout, its output. */
async function repoGit(repoPath: string, ...args: string[]): Promise<string> {
  const env = await repositoryGitEnvAsync(repoPath);
  return (await execFileAsync('git', args, { cwd: repoPath, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 }))
    .stdout;
}

/**
 * B-523-T01: the commit a job's rules are read from: where its branch leaves the default branch (the remote's first),
 * whatever start ref it ran from, since a restart's start ref (F-228's install commit, a lane's checked commit) can sit
 * on the job's own commits. Undefined when git cannot say.
 */
async function jobStartCommit(repoPath: string, branch: string, defaultBranch: string): Promise<string | undefined> {
  try {
    const main = await repoGit(
      repoPath,
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/remotes/origin/${defaultBranch}`,
    ).then(
      () => `origin/${defaultBranch}`,
      () => defaultBranch,
    );
    return (await repoGit(repoPath, 'merge-base', `refs/heads/${branch}`, main)).trim();
  } catch {
    return undefined;
  }
}

/** B-523-T01: which of `files` are regular files in `commit` (a link or folder is not). */
async function committedFiles(repoPath: string, commit: string, files: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!files.length) return found;
  for (const entry of (await repoGit(repoPath, 'ls-tree', '-z', commit, '--', ...files)).split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (m) found.set(m[2]!, m[1]!);
  }
  return found;
}

/** B-523-T01: a regular file's text as committed in `commit`; null when it is missing, a link or a folder. */
async function committedFile(repoPath: string, commit: string, file: string): Promise<string | null> {
  try {
    const blob = (await committedFiles(repoPath, commit, [file])).get(file);
    return blob ? await repoGit(repoPath, 'cat-file', 'blob', blob) : null;
  } catch {
    return null;
  }
}

/**
 * B-523-T01: the procedure files a backlog step triggers, from its task file's resources and AGENTS.md as committed at
 * the job's start: the backlog rules for a record (`docs/work/`), each row of AGENTS.md's procedure table whose trigger
 * names a folder the resources reach (the style guide with the Angular rules), and the coverage guide for `test/`. Only
 * relative regular files under `docs/` in that commit, at most PROCEDURES_MAX; the prompt is unchanged when the step
 * has no task file or triggers none.
 */
async function withStepProcedures(
  prompt: string,
  repoPath: string,
  start: string | undefined,
  agentsMd: string | null,
  stepId: string | undefined,
): Promise<string> {
  if (!start || !stepId || !/^[A-Z]-\d{3}-T\d{2}$/.test(stepId)) return prompt;
  let resources: unknown;
  try {
    const task = await committedFile(repoPath, start, `docs/work/tasks/${stepId}.json`);
    resources = (JSON.parse(task ?? '') as { resources?: unknown }).resources;
  } catch {
    return prompt;
  }
  if (!Array.isArray(resources)) return prompt;
  const reaches = (folder: string) => resources.some((r) => typeof r === 'string' && r.startsWith(folder));
  const files = reaches('docs/work/') ? ['docs/BACKLOG-RULES.md'] : [];
  for (const [, trigger, file] of (agentsMd ?? '').matchAll(/^\|([^|]+)\|\s*\[[^\]]+\]\(([^)\s]+)\)/gm))
    if ([...trigger!.matchAll(/`([^`]+\/)`/g)].some(([, folder]) => reaches(folder!))) {
      files.push(file!);
      if (file === 'docs/agents/angular.md') files.push('docs/STYLE-GUIDE.md');
    }
  if (reaches('test/')) files.push('docs/agents/coverage-guide.md');
  // Review of #2344: AGENTS.md is the repository's text, so a named file must be a relative regular file under docs/
  // (no `..`, no link), and at most PROCEDURES_MAX are named.
  const named = [...new Set(files)].filter((f) => /^docs\/[\w./-]+$/.test(f) && !f.split('/').includes('..'));
  const regular = await committedFiles(repoPath, start, named).catch(() => new Map<string, string>());
  const found = named.filter((f) => regular.has(f)).slice(0, PROCEDURES_MAX);
  return found.length
    ? `${prompt}\n\nProcedures this step triggers (from its task file's resources; AGENTS.md, "Procedures: read before the task"): read ${found.join(', ')} before you change files.`
    : prompt;
}

const fmt = (n: number) => n.toLocaleString('en-US');

/**
 * F-128-T01: measures the repository's instruction files and the task prompt with the route's counter (characters ÷ 4
 * when it has none) and refuses, before anything runs, a window that cannot hold them plus the working headroom.
 */
export function admitCodingRoute(repoPath: string, prompt: string, route: CodingRoute): void {
  const count = route.countTokens ?? ((text: string) => Math.ceil(text.length / 4));
  let instructionTokens = 0;
  for (const file of CODING_INSTRUCTION_FILES) {
    const path = join(repoPath, file);
    if (existsSync(path)) instructionTokens += count(readFileSync(path, 'utf8'));
  }
  const taskTokens = count(prompt);
  const needed = instructionTokens + taskTokens + CODING_HEADROOM_TOKENS;
  if (route.contextTokens < Math.max(needed, CODING_MIN_CONTEXT_TOKENS))
    throw new Error(
      `Coding route refused: ${fmt(instructionTokens)} instruction tokens + ${fmt(taskTokens)} task tokens + ` +
        `${fmt(CODING_HEADROOM_TOKENS)} headroom need ${fmt(needed)}, but the route's context window holds ` +
        `${fmt(route.contextTokens)} (a coding job needs at least ${fmt(CODING_MIN_CONTEXT_TOKENS)}).`,
    );
}

/**
 * B-374: the configured checkout's local default branch is never pulled, so a job starts from the remote's: fetch
 * `origin`, then `origin/<default>`. A repository with no `origin` has nothing newer to start from.
 * B-436-T02: asynchronous child processes, so a fetch that waits on the network never holds the nervous event loop.
 */
export async function freshDefaultRef(
  repoPath: string,
  defaultBranch: string,
  timeoutMs?: number,
  dataDir?: string,
): Promise<string> {
  const bound = timeoutMs ? { timeout: timeoutMs } : {};
  return withOwnGitFolder(repoPath, { dataDir }, async (env) => {
    const cwd = resolve(repoPath);
    const remotes = (await execFileAsync('git', ['remote'], { cwd, encoding: 'utf8', env, ...bound })).stdout;
    if (!remotes.split('\n').includes('origin')) return defaultBranch;
    const args = ['fetch', '--quiet', 'origin', defaultBranch];
    if (timeoutMs === undefined) await execFileAsync('git', args, { cwd, env });
    else {
      const r = await runRemoteGitAsync(args, { cwd, env, timeoutMs });
      if (r.timedOut) throw new Error(`git fetch did not finish within ${timeoutMs / 1000} s; NERV stopped it.`);
      if (r.status !== 0) throw new Error(`git fetch failed: ${r.spawnError ?? r.err.trim()}`);
    }
    return `origin/${defaultBranch}`;
  });
}

/**
 * B-383: a run that failed after it began (a timeout, an SDK error) keeps its work: whatever the agent left uncommitted
 * is committed on the job branch as work in progress, never pushed. Returns what the job's detail says about it.
 * B-392: the job's HEAD is detached for the run and NERV has moved the branch to it (`adoptJobCommits`), so the WIP
 * commit is made only when HEAD is still detached at the branch's tip, and the branch moves to it only from that tip.
 * B-376: the commit is built with plumbing, never through the job's HEAD, index, COMMIT_EDITMSG or logs: the worktree
 * goes into an index in a folder of NERV's own, `commit-tree` makes the commit on the tip, and the branch moves in the
 * repository's own checkout. A HEAD the job re-points meanwhile moves nothing; NERV then detaches HEAD at the commit
 * and puts its index in place, both by renaming (`replaceAdminFile`).
 */
async function keepWork(
  worktreePath: string,
  branch: string,
  why: 'timed out' | 'failed' | 'reached its limit' | 'ran out of credit',
): Promise<string> {
  const where = `branch ${branch}, worktree ${worktreePath}`;
  const message = `WIP: job ${why}`;
  try {
    const commit = await commitOnJobTip(worktreePath, message, (add) => add('-A'));
    return commit
      ? `The work in progress is committed as "${message}" (${where}); nothing was pushed.`
      : `No uncommitted work was left (${where}).`;
  } catch (e) {
    const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
    return `The work in progress could not be committed (${why}): it stays uncommitted in ${where}.`;
  }
}

/**
 * `git add` of a job's files, `NESTED_OUT` as well: it has no such option, so the nested repositories that `index` names
 * are left out by path and stay the commits they are there. A name that git may write in another way (a decomposed accent
 * on a Mac, bytes that are no text) would not be left out, so nothing is added then.
 */
async function addJobFiles(worktreePath: string, env: NodeJS.ProcessEnv, args: readonly string[]): Promise<void> {
  const git = async (...a: string[]) =>
    (await execFileAsync('git', a, { cwd: worktreePath, encoding: 'utf8', env, maxBuffer: 4 * MAX_INDEX_BYTES }))
      .stdout;
  const nested = (await git('ls-files', '--stage', '-z'))
    .split('\0')
    .filter((entry) => entry.startsWith('160000 '))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  if (nested.some((name) => name !== name.normalize('NFC') || name.includes('\uFFFD')))
    throw new Error('a nested repository has a name that git may write in another way');
  await git(
    'add',
    ...args,
    ...(args.includes('--') ? [] : ['--']),
    ...nested.map((name) => `:(top,exclude,literal)${name}`),
  );
}

/** The tree of an index: git may write the index again here, and then runs a filter on a file of the same second. */
const writeJobTree = async (worktreePath: string, env: NodeJS.ProcessEnv): Promise<string> =>
  (await execFileAsync('git', ['write-tree'], { cwd: worktreePath, encoding: 'utf8', env })).stdout.trim();

/** B-614: a job's work as its run left it: the commit, and every file that Git does not ignore. */
export interface JobWorkState {
  head: string;
  /** The Git tree of the files as they are, committed or not. */
  files: string;
}

/**
 * B-614: the state of a job's worktree between two runs. Throws when its HEAD is not detached at its branch, as NERV
 * leaves it (`adoptJobCommits`). Read as `commitOnJobTip` reads it, and written nowhere: the index and the new objects go
 * into a folder of NERV's own, deleted at the end.
 */
export async function jobWorkState(worktreePath: string, dataDir?: string): Promise<JobWorkState> {
  const { repoPath, common, branch } = jobGitDirs(worktreePath);
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-state-'));
  try {
    const objects = join(scratch, 'objects');
    mkdirSync(objects);
    const env = {
      ...(await jobWorktreeGitEnvAsync(worktreePath)),
      GIT_INDEX_FILE: join(scratch, 'index'),
      GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common, 'objects'),
    };
    const git = async (...args: string[]) =>
      (await execFileAsync('git', args, { cwd: worktreePath, encoding: 'utf8', env })).stdout.trim();
    const tip = (
      await execFileAsync('git', ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`], {
        cwd: repoPath,
        encoding: 'utf8',
        env: await repositoryGitEnvAsync(repoPath),
      })
    ).stdout.trim();
    const attached = await git('symbolic-ref', '-q', 'HEAD').then(
      () => true,
      () => false,
    );
    if (attached || (await git('rev-parse', '--verify', 'HEAD^{commit}')) !== tip)
      throw new Error(`HEAD is not at ${branch}`);
    await git('read-tree', tip);
    return await withOwnGitFolder(repoPath, { base: jobBase(), worktree: worktreePath, dataDir }, async (own) => {
      const { GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES } = env;
      const ownEnv = { ...own, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_ALTERNATE_OBJECT_DIRECTORIES };
      await addJobFiles(worktreePath, ownEnv, ['-A']);
      return { head: tip, files: await writeJobTree(worktreePath, ownEnv) };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * B-392, B-376: a commit NERV makes on the job's branch (keepWork's WIP commit, F-228's package files), built with
 * plumbing, never through the job's HEAD, index, COMMIT_EDITMSG or logs: `stage` adds the worktree's files into an index
 * in a folder of NERV's own, `commit-tree` makes the commit on the branch tip, and the branch moves in the repository's
 * own checkout. Only while the job's HEAD is still detached at the tip (`adoptJobCommits` moved the branch there); a
 * HEAD the job re-points meanwhile moves nothing. NERV then detaches HEAD at the commit and puts its index in place, both
 * by renaming (`replaceAdminFile`). Returns the commit, or null when the stage changed nothing.
 */
export async function commitOnJobTip(
  worktreePath: string,
  message: string,
  stage: (add: (...args: string[]) => Promise<unknown>) => Promise<unknown>,
): Promise<string | null> {
  const { repoPath, common, admin, branch } = jobGitDirs(worktreePath);
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-wip-'));
  try {
    const index = join(scratch, 'index');
    const jobEnv = { ...(await jobWorktreeGitEnvAsync(worktreePath)), GIT_INDEX_FILE: index };
    // Refs are read and written through a Git folder of NERV's own that names the common one: git's ref store follows
    // a `commondir` file in the folder it runs in whatever GIT_COMMON_DIR says, and its HEAD is never the job's.
    const own = join(scratch, 'git');
    mkdirSync(own);
    writeFileSync(join(own, 'commondir'), `${common}\n`);
    const repoEnv = withGitConfig(
      { ...(await repositoryGitEnvAsync(repoPath)), GIT_DIR: own },
      { 'core.hooksPath': '/dev/null' },
    );
    const git = async (env: NodeJS.ProcessEnv, ...args: string[]) =>
      (await execFileAsync('git', args, { cwd: worktreePath, encoding: 'utf8', env })).stdout.trim();
    writeFileSync(
      join(own, 'HEAD'),
      `${await git(jobEnv, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`)}\n`,
    );
    // The admin folder's HEAD is the agent's to write as well: a HEAD that names a branch, or a commit NERV refused to
    // adopt, gets no commit.
    const tip = await git(repoEnv, 'rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`);
    let attached = true;
    try {
      await git(jobEnv, 'symbolic-ref', '-q', 'HEAD');
    } catch {
      attached = false;
    }
    if (attached || (await git(jobEnv, 'rev-parse', '--verify', 'HEAD^{commit}')) !== tip)
      throw new Error(`HEAD is not ${branch}`);
    await git(jobEnv, 'read-tree', tip);
    const tree = await withOwnGitFolder(repoPath, { base: jobBase(), worktree: worktreePath }, async (own) => {
      const env = { ...own, GIT_INDEX_FILE: index };
      await stage((...args) => addJobFiles(worktreePath, env, args));
      return writeJobTree(worktreePath, env);
    });
    if (tree === (await git(repoEnv, 'rev-parse', `${tip}^{tree}`))) return null;
    // B-480: an identity is always set, never left to git's guess (user.useConfigOnly, a host git cannot name): the
    // repository's configured one when it has one, else NERV's own.
    const configured = async (key: string): Promise<string> => {
      try {
        return await git(repoEnv, 'config', '--get', key);
      } catch {
        return '';
      }
    };
    const name = (await configured('user.name')) || 'NERV';
    const email = (await configured('user.email')) || 'nerv@users.noreply.invalid';
    const commit = await git(
      {
        ...repoEnv,
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
      },
      'commit-tree',
      tree,
      '-p',
      tip,
      '-m',
      message,
    );
    await git(repoEnv, 'update-ref', '-m', message, `refs/heads/${branch}`, commit, tip);
    await jobWorktreeGitEnvAsync(worktreePath); // its checks, off the event loop
    pointJobHead(worktreePath, commit, true);
    replaceAdminFile(admin, 'index', readFileSync(index));
    return commit;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A job's new worktree on its own new branch, which pulls from nowhere: no key for it goes into the shared config. Git
 * makes it empty, with no hook and the good config; its files come through `withOwnGitFolder`.
 */
async function addJobWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  startRef: string,
  shared: SharedConfigJob,
): Promise<void> {
  const git = async (...args: string[]) =>
    execFileAsync('git', args, {
      cwd: repoPath,
      env: withGitConfig(await refWriteGitEnvAsync(repoPath), { 'core.hooksPath': '/dev/null' }),
    });
  await shared.inTurn(() =>
    git('worktree', 'add', '--no-checkout', '--no-track', '-b', branch, worktreePath, startRef),
  );
  try {
    await withOwnGitFolder(repoPath, { worktree: worktreePath }, (env) =>
      execFileAsync('git', ['read-tree', '--reset', '-u', 'HEAD'], { cwd: worktreePath, env }),
    );
  } catch (e) {
    // Without its files a later run would take them for deleted.
    await shared.inTurn(() => git('worktree', 'remove', '--force', worktreePath)).catch(() => undefined);
    throw e;
  }
}

/**
 * Runs a coding-agent change inside a fresh git worktree branched from the repository's default branch,
 * keeping the primary checkout untouched, reporting diff/test/spend, and leaving the worktree for inspection
 * if cancelled (F-084-T02).
 */
export async function runCodingJobInWorktree(
  request: CodingJobRequest,
  allowlist: readonly AllowedCodingRepo[],
  runner: CodingJobAgentRunner,
  options: {
    signal?: AbortSignal;
    startRef?: string;
    onOutput?: (chunk: string) => void;
    onMessage?: (message: unknown) => void;
    route?: CodingRoute;
    /** NERV's data folder: where the copy of the shared Git config is kept while jobs run (`joinSharedConfig`). */
    dataDir?: string;
  } = {},
): Promise<CodingJobResult> {
  const repo = allowlist.find((r) => r.id === request.repoId);
  if (!repo) {
    throw new Error(`Repository "${request.repoId}" is not in the owner-approved coding allowlist.`);
  }
  const safeJobId = request.jobId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeJobId) {
    throw new Error('Coding jobId must contain alphanumeric characters.');
  }

  const repoPath = resolve(repo.localPath);
  // B-376: a repository NERV runs no job in (per-worktree config, reftable) is refused before any worktree is made.
  // B-436-T05: every git call of a start and an adoption is a child process the event loop does not wait for.
  await repositoryGitEnvAsync(repoPath);
  if (options.route) admitCodingRoute(repoPath, request.prompt, options.route);
  const worktreesDir = join(dirname(repoPath), `${repoPath.split(/[\\/]/).pop()}.worktrees`);
  const worktreePath = join(worktreesDir, `job-${safeJobId}`);
  const branch = `coding/${safeJobId}`;
  // B-387-T02: a job the runner refuses (see `refusal`) leaves no worktree or branch behind.
  const refused = runner.refusal?.();
  if (refused)
    return {
      status: 'not_started',
      repoId: repo.id,
      worktreePath,
      branch,
      diffSummary: '',
      testResult: { passed: false, summary: refused },
      spend: { tokens: 0, costUsd: 0 },
      ...(runner.outOfDayCredit?.() ? { dayCredit: true } : {}),
    };
  mkdirSync(worktreesDir, { recursive: true });

  // B-389: a Codex or OpenCode agent is not sandboxed like a Claude one and could plant a program in the repository's
  // shared Git config (core.fsmonitor, gpg.program, …): it is put back before this job takes anything from it.
  const shared = await joinSharedConfig(realpathSync.native(join(repoPath, '.git')), branch, options.dataDir);
  let start: string | undefined;
  let agentsMd: string | null;
  try {
    if (!existsSync(worktreePath)) {
      // B-436-T02: the fetch and the checkout run off the nervous event loop.
      // F-239-T02: two fetches would fail on each other's ref locks. A fetch that hangs holds the next start of its
      // repository for two minutes at most.
      const startRef =
        options.startRef ??
        (await inTurn('fetch', repoPath, () => freshDefaultRef(repoPath, repo.defaultBranch, 2 * 60_000)));
      await addJobWorktree(repoPath, worktreePath, branch, startRef, shared);
    }
    // B-523-T01: the job's rules and procedure table are read from its start commit, before the agent runs.
    start = await jobStartCommit(repoPath, branch, repo.defaultBranch);
    agentsMd = start ? await committedFile(repoPath, start, 'AGENTS.md') : null;
    await shared.began();
  } catch (e) {
    await shared.leave();
    throw e;
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  // B-452: refused commits leave the job's work uncommitted, at its start commit; no WIP commit is made of it.
  let commitsRefused = false;
  // What the run spent, kept when NERV then refuses its commits.
  let spend: CodingJobResult['spend'] = { tokens: 0, costUsd: 0 };
  try {
    await detachJobHeadAsync(worktreePath);
    // B-392: the job's commits are taken after every run, also a failed or cancelled one; the agent's own error stays
    // first when NERV refuses them too. B-389: the shared config is put back before NERV runs git on the job's objects.
    const adopt = () =>
      adoptJobCommits(worktreePath).catch((e: unknown) => {
        commitsRefused = true;
        throw e;
      });
    const adopted = () =>
      adopt().then(
        (note) => note && `; ${note}`,
        (e: unknown) => `; ${e instanceof Error ? e.message : String(e)}`,
      );
    let out: CodingJobAgentOutput;
    let prompt: string;
    try {
      // B-436-T02: a Stop that came while the fetch and the worktree ran (asynchronous now) starts no agent.
      if (controller.signal.aborted) throw new Error('Stopped before the agent started.');
      prompt = await withStepProcedures(request.prompt, repoPath, start, agentsMd, request.stepId);
    } catch (e) {
      const note = closedJobRun(worktreePath); // no agent ran: nothing to adopt
      throw note ? new Error(`${e instanceof Error ? e.message : String(e)} ${note}`) : e;
    }
    startAgentsMd.set(resolve(worktreePath), agentsMd);
    try {
      out = await runner(worktreePath, prompt, controller.signal, options.onOutput, options.onMessage);
    } catch (err) {
      const changed = await shared.changed();
      const first = changed ? withMessage(err, changed) : err;
      const why = await adopted();
      throw why ? withMessage(first, `${first instanceof Error ? first.message : String(first)}${why}`) : first;
    } finally {
      startAgentsMd.delete(resolve(worktreePath));
    }
    spend = {
      tokens: out.tokens,
      costUsd: out.costUsd,
      ...(out.tokensUnknown ? { tokensUnknown: true as const } : {}),
      ...(out.costUnknown ? { costUnknown: true as const } : {}),
      ...(out.usage ? { usage: out.usage } : {}),
      ...(out.unsettledUsd === undefined ? {} : { unsettledUsd: out.unsettledUsd }),
    };
    const configWords = await shared.changed();
    if (configWords)
      return {
        status: 'failed',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: await summarizeWorktreeDiff(worktreePath),
        testResult: { passed: false, summary: `${configWords}${await adopted()}` },
        spend,
      };
    // On a line of its own: the agent's last line may be one NERV reads (`NERV-PACKAGE-REQUEST`).
    const note = await adopt().then((n) => n && `\n${n}`);
    if (controller.signal.aborted) {
      return {
        status: 'cancelled',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: await summarizeWorktreeDiff(worktreePath),
        testResult: { passed: false, summary: `Cancelled before completion${note}` },
        spend,
      };
    }
    if (out.reachedLimit) {
      const diffSummary = await summarizeWorktreeDiff(worktreePath);
      const leftover = await keepWork(worktreePath, branch, 'reached its limit');
      return {
        status: 'failed',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary,
        testResult: { passed: false, summary: `${out.testSummary}${note} ${leftover}` },
        leftover,
        spend,
        reachedLimit: true,
      };
    }
    const diffSummary = await summarizeWorktreeDiff(worktreePath);
    const kept = out.cut && !out.notStarted ? await keepWork(worktreePath, branch, 'ran out of credit') : null;
    return {
      status: out.notStarted ? 'not_started' : out.cut === 'day' ? 'failed' : 'completed',
      repoId: repo.id,
      worktreePath,
      branch,
      diffSummary,
      testResult: { passed: out.testPassed, summary: `${out.testSummary}${note}${kept ? ` ${kept}` : ''}` },
      ...(kept ? { leftover: kept } : {}),
      spend,
      ...(out.cut === 'day' ? { dayCredit: true } : {}),
      ...(out.limit ? { limit: out.limit } : {}),
    };
  } catch (err) {
    if (controller.signal.aborted) {
      const used = err instanceof CodingAgentError ? err.spend : spend;
      const note =
        err instanceof CodingAgentError && err.incomplete
          ? '; reported usage may be incomplete'
          : used.tokensUnknown
            ? '; usage was not reported'
            : '';
      return {
        status: 'cancelled',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: await summarizeWorktreeDiff(worktreePath),
        testResult: { passed: false, summary: `Cancelled; worktree preserved for inspection${note}` },
        spend: used,
      };
    }
    const why = err instanceof Error ? err.message : String(err);
    const answer = err instanceof CodingAgentError && err.answer ? ` The agent's answer: ${err.answer}` : '';
    const diffSummary = await summarizeWorktreeDiff(worktreePath);
    const leftover = commitsRefused
      ? undefined
      : await keepWork(worktreePath, branch, /timed out after \d+ ms/.test(why) ? 'timed out' : 'failed');
    return {
      status: 'failed',
      repoId: repo.id,
      worktreePath,
      branch,
      diffSummary,
      testResult: {
        passed: false,
        summary: `${why}.${leftover ? ` ${leftover}` : ''}${answer}`,
      },
      ...(leftover ? { leftover } : {}),
      spend: err instanceof CodingAgentError ? err.spend : spend,
      error: why,
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    await shared.leave();
  }
}

const PINNED_TEMPLATE_TAG_RE = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface HarnessJobRequest {
  repoId: string;
  jobId: string;
  templateRepo: string;
  templateTag: string;
  prompt?: string;
}

export interface HarnessJobContext {
  templateRepo: string;
  templateTag: string;
  applyProcedurePath: 'APPLY.md';
}

export type HarnessJobRunner = (
  worktreePath: string,
  prompt: string,
  context: HarnessJobContext,
  signal: AbortSignal,
) => Promise<CodingJobAgentOutput>;

export interface HarnessJobResult extends CodingJobResult {
  templateRepo: string;
  templateTag: string;
  applyProcedurePath: 'APPLY.md';
  prGateTool: 'coding.push_pr';
}

/** Validates that a harness job uses a pinned semantic-version release tag, never a branch or cached ref (F-091-T01). */
export function assertPinnedTemplateTag(tag: string): string {
  const trimmed = tag.trim();
  if (!PINNED_TEMPLATE_TAG_RE.test(trimmed)) {
    throw new Error(`Harness job requires a pinned release tag (e.g. v10.1.0); refused "${tag || '(empty)'}".`);
  }
  return trimmed;
}

/**
 * Runs a harness application coding job in a fresh worktree from a pinned template tag,
 * instructs the runner to follow `APPLY.md` and run project checks, and prepares the Orange PR gate (F-091-T01).
 */
export async function runHarnessJobInWorktree(
  request: HarnessJobRequest,
  allowlist: readonly AllowedCodingRepo[],
  runner: HarnessJobRunner,
  options: { signal?: AbortSignal; startRef?: string; dataDir?: string } = {},
): Promise<HarnessJobResult> {
  const templateTag = assertPinnedTemplateTag(request.templateTag);
  const templateRepo = request.templateRepo.trim();
  if (!templateRepo) {
    throw new Error('Harness job requires a templateRepo URL or path.');
  }
  const applyProcedurePath = 'APPLY.md' as const;
  const prompt =
    request.prompt?.trim() ||
    `Apply project-harness pinned release ${templateTag} from ${templateRepo} by following ${applyProcedurePath} and running the project's checks.`;
  const context: HarnessJobContext = { templateRepo, templateTag, applyProcedurePath };

  const result = await runCodingJobInWorktree(
    { repoId: request.repoId, jobId: request.jobId, prompt },
    allowlist,
    (worktreePath, jobPrompt, signal) => runner(worktreePath, jobPrompt, context, signal),
    options,
  );
  return {
    ...result,
    templateRepo,
    templateTag,
    applyProcedurePath,
    prGateTool: 'coding.push_pr',
  };
}

/** Builds the Orange-gated `coding.push_pr` action proposal for a completed harness job (F-091-T01). */
export function buildHarnessPushProposal(
  result: HarnessJobResult,
  options: { baseBranch: string; title?: string; body?: string; remote?: string },
): {
  tool: 'coding.push_pr';
  stage: 'production';
  args: {
    worktreePath: string;
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
    diffSummary: string;
    head: string;
    remote?: string;
  };
} {
  return {
    tool: 'coding.push_pr',
    stage: 'production',
    args: {
      worktreePath: result.worktreePath,
      branch: result.branch,
      baseBranch: options.baseBranch,
      title: options.title?.trim() || `chore(harness): apply template ${result.templateTag}`,
      body:
        options.body?.trim() ||
        `Applied ${result.templateRepo} @ ${result.templateTag} via ${result.applyProcedurePath}.\nChecks: ${result.testResult.summary}`,
      diffSummary: result.diffSummary,
      // F-191-T19: the commit the job left on its branch, which the card approves.
      head: branchHead(result.worktreePath, result.branch),
      ...(options.remote ? { remote: options.remote } : {}),
    },
  };
}

/** What F-224's automatic Open PR card needs to know about a finished job's branch. */
export interface JobBranchCommits {
  /** The ref the job started from: `origin/<default>` when the repository has it (B-374), else `<default>`. */
  base: string;
  /** Commits on the branch that the base does not have. */
  count: number;
  /** The newest commit's subject. */
  tip: string;
  /** `git diff --stat` of the branch against the base, for the card. */
  stat: string;
  /** F-191-T19: the commit that stat describes, which the card approves. */
  head: string;
}

/**
 * F-224: the commits a job's branch holds beyond its base. Git runs in the repository's own checkout, never in the job
 * worktree whose `.git` file the agent can rewrite (B-383), with only PATH and HOME from NERV's environment.
 */
export function jobBranchCommits(repo: AllowedCodingRepo, branch: string): JobBranchCommits {
  const repoPath = resolve(repo.localPath);
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  const run = (args: string[]) =>
    execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
  let base = repo.defaultBranch;
  try {
    run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${repo.defaultBranch}`]);
    base = `origin/${repo.defaultBranch}`;
  } catch {
    // No origin copy of the default branch: the job started from the local one.
  }
  // B-412-T01: the branch is read once; the count and the stat run over that commit, so all describe the same head.
  // for-each-ref, not log: log honours log.showSignature and gpg.program from the shared config a job can write.
  const read = run(['for-each-ref', '--format=%(objectname) %(subject)', `refs/heads/${branch}`]);
  const space = read.indexOf(' ');
  const head = space < 0 ? read : read.slice(0, space);
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) throw new Error(`Branch ${branch} has no commit.`);
  return {
    base,
    count: Number(run(['rev-list', '--count', `${base}..${head}`])),
    tip: space < 0 ? '' : read.slice(space + 1),
    stat: run(['diff', ...SUBMODULES_TOO, '--stat', `${base}...${head}`]),
    head,
  };
}

/**
 * F-216-T08: what a job's branch came to, for the history: its commit, how many it has beyond its base and how many
 * files and lines they change. Git runs as in `jobBranchCommits`, without waiting on the event loop. The job's end waits
 * for this, so all of it has one time limit.
 */
export async function jobBranchWork(
  repo: AllowedCodingRepo,
  branch: string,
  signal: AbortSignal = AbortSignal.timeout(30_000),
): Promise<{
  head: string;
  commits: number;
  files: number;
  lines: { added: number; removed: number };
  pushed: boolean;
}> {
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  const run = async (...args: string[]) =>
    (
      await execFileAsync('git', ['-C', resolve(repo.localPath), ...args], { encoding: 'utf8', env, signal })
    ).stdout.trim();
  const remote = `refs/remotes/origin/${repo.defaultBranch}`;
  const base = (await run('for-each-ref', '--format=%(refname)', remote)) || `refs/heads/${repo.defaultBranch}`;
  const head = await run('rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`);
  const files = await run('diff', '--shortstat', '--no-ext-diff', '--no-textconv', `${base}...${head}`);
  return {
    head,
    commits: Number(await run('rev-list', '--count', `${base}..${head}`)),
    files: Number(/^(\d+) files? changed/.exec(files)?.[1] ?? 0),
    lines: {
      added: Number(/(\d+) insertion/.exec(files)?.[1] ?? 0),
      removed: Number(/(\d+) deletion/.exec(files)?.[1] ?? 0),
    },
    pushed: !!(await run('for-each-ref', '--format=%(refname)', `refs/remotes/origin/${branch}`)),
  };
}

/** B-476-T01: a test file: under a test folder, or named `*.test.*` / `*.spec.*`. */
const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
/** B-476-T01: records and prose, which may go in either commit. */
const NOT_SOURCE = /^docs\/|\.md$/;
/** B-551-T01: the backlog's own files and the changelog, never a fix; a guide or another document can be one. */
const RECORD_FILE = /^docs\/(work|archive)\/|^docs\/BACKLOG\.md$|^changelog\/|(^|\/)CHANGELOG\.md$/;

/**
 * B-551-T01: whether a step's `resources` say its task is only a test (a flaky test made steady, a missing test
 * added): they name a test, and nothing but tests, records and generated files.
 */
export function isTestOnlyStep(resources: readonly string[]): boolean {
  return (
    resources.some((r) => TEST_FILE.test(r)) &&
    resources.every((r) => TEST_FILE.test(r) || RECORD_FILE.test(r) || r.startsWith('generated:'))
  );
}

/**
 * B-476-T01: why a job's branch does not commit its failing test before the fix, or null when it does. Some commit
 * before the first one that changes source must change a test (that commit changes no source, being before it).
 * B-551-T01: a branch that changes a test and otherwise only records holds no fix, so it is refused too, unless the
 * step is only a test (`testOnly`). A branch with no test and no source is not refused. Git runs in the repository's
 * own checkout, as jobBranchCommits does.
 */
export function testFirstRefusal(
  repo: AllowedCodingRepo,
  branch: string,
  testOnly = false,
): { cause: 'test-first' | 'fix-missing'; reason: string } | null {
  const { base, head } = jobBranchCommits(repo, branch);
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  const run = (args: string[]) =>
    execFileSync('git', ['-C', resolve(repo.localPath), ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    }).trim();
  const commits = run(['rev-list', '--reverse', `${base}..${head}`])
    .split('\n')
    .filter(Boolean);
  let testSeen = false;
  let fixSeen = false;
  for (const sha of commits) {
    const files = run(['diff-tree', '-z', '-r', '--name-only', '--no-commit-id', sha]).split('\0').filter(Boolean);
    const source = files.some((f) => !TEST_FILE.test(f) && !NOT_SOURCE.test(f));
    if (source && !testSeen)
      return {
        cause: 'test-first',
        reason: `its commits do not put the failing test first: ${sha.slice(0, 8)} changes source with no earlier commit holding only the failing test. Commit the failing test alone first, then the fix.`,
      };
    if (files.some((f) => TEST_FILE.test(f))) testSeen = true;
    if (files.some((f) => !TEST_FILE.test(f) && !RECORD_FILE.test(f))) fixSeen = true;
  }
  if (testSeen && !fixSeen && !testOnly)
    return {
      cause: 'fix-missing',
      reason:
        'its branch holds only the failing test, the fix is missing. The fix is part of this step: commit the failing test alone first, then the fix.',
    };
  return null;
}
