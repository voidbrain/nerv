import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

export interface AllowedCodingRepo {
  id: string;
  localPath: string;
  defaultBranch: string;
}

export interface CodingJobRequest {
  repoId: string;
  jobId: string;
  prompt: string;
}

export interface CodingJobAgentOutput {
  testPassed: boolean;
  testSummary: string;
  tokens: number;
  costUsd: number;
  /** F-090-T14: the agent stopped at its usage or session limit (Claude). */
  limit?: { sessionId: string; resetAt: number };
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
) => Promise<CodingJobAgentOutput>) & {
  /** B-387-T02: why the runner would refuse to start now (a cap), asked before the worktree is made. */
  refusal?: () => string | undefined;
};

/** B-383: a runner failure that still knows what the run spent (an API-credit job counts it at the proxy). */
export class CodingAgentError extends Error {
  readonly spend: CodingJobResult['spend'];
  constructor(message: string, spend: CodingJobResult['spend']) {
    super(message);
    this.spend = spend;
  }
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
    /** B-383: the API-credit reservation a run with no result left in place (its cost is not known for sure). */
    unsettledUsd?: number;
  };
  limit?: { sessionId: string; resetAt: number };
  /** F-221-T01: a failed run's runner error (what the runner threw), apart from the agent's own summary. */
  error?: string;
}

export interface CodingJobPushRequest {
  worktreePath: string;
  branch: string;
  baseBranch: string;
  title: string;
  body?: string;
  remote?: string;
  /** F-191-T19: the commit the owner approved (the one the card's diff describes); only this commit is pushed. */
  head: string;
}

export type CodingJobPrOpener = (opts: {
  worktreePath: string;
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
}

/**
 * B-196, B-199: where gh, git and the coding agents usually live when a service manager's PATH does not list them: the
 * system folders, then the user's own (`~/.local/bin` for Claude's installer, `~/.opencode/bin` for opencode's).
 */
export function toolDirs(home: string | undefined = process.env.HOME): string[] {
  const system = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin'];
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

/** Opens the PR with the GitHub CLI; a missing `gh` is a plain setup message, never ENOENT (B-196). */
export function defaultPrOpener(
  opts: { worktreePath: string; branch: string; baseBranch: string; title: string; body: string },
  dirs: readonly string[] = toolDirs(),
): string {
  try {
    return execFileSync(
      'gh',
      ['pr', 'create', '--head', opts.branch, '--base', opts.baseBranch, '--title', opts.title, '--body', opts.body],
      {
        cwd: opts.worktreePath,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: gitCommandEnv(process.env, dirs),
      },
    ).trim();
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') throw new Error(GH_MISSING);
    throw e;
  }
}

/**
 * Pushes a coding-job branch to the configured remote and opens a pull request, returning the PR URL (F-084-T03).
 * Must only be invoked behind an approved Orange (`write-external`) action gate.
 */
export function pushBranchAndOpenPr(
  request: CodingJobPushRequest,
  opener: CodingJobPrOpener = defaultPrOpener,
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
  const head = request.head.trim();
  // B-412-T02: a SHA-256 repository's commit IDs are 64 characters.
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
    throw new Error('head must be the commit the card approves: a 40-character SHA-1 or 64-character SHA-256 ID.');
  // F-191-T19: the branch must still be at the approved commit: newer commits were never on the owner's card.
  const now = branchHead(worktreePath, branch);
  if (now !== head)
    throw new Error(
      `${branch} moved past the approved commit ${head.slice(0, 8)} (now ${now.slice(0, 8)}): nothing was pushed. Open a new PR card for the newer commits.`,
    );
  // Push the approved SHA itself, not the branch name; with a SHA source `-u` would set no upstream, so none is asked.
  execFileSync('git', ['-C', worktreePath, 'push', remote, `${head}:refs/heads/${branch}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: gitCommandEnv(),
  });
  try {
    const prUrl = opener({ worktreePath, branch, baseBranch, remote, title, body }).trim();
    if (!prUrl) {
      throw new Error('PR opener did not return a pull request URL.');
    }
    return { branch, remote, prUrl, head };
  } catch (e) {
    // B-312: no PR names the pushed branch: delete it from the remote too, then report the opener's error.
    try {
      execFileSync('git', ['-C', worktreePath, 'push', remote, '--delete', branch], {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        env: gitCommandEnv(),
      });
    } catch {
      // The opener's error is the one to report; a branch left behind is what happened before.
    }
    throw e;
  }
}

/** F-191-T19: the commit a branch points at now. */
export function branchHead(worktreePath: string, branch: string): string {
  return execFileSync('git', ['-C', worktreePath, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: gitCommandEnv(),
  }).trim();
}

function summarizeWorktreeDiff(repoPath: string, worktreePath: string): string {
  try {
    const run = worktreeGit(repoPath, worktreePath);
    return [run('diff', '--stat'), run('status', '--short')].filter(Boolean).join('\n') || '(no changes)';
  } catch (e) {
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
 */
export function freshDefaultRef(repoPath: string, defaultBranch: string, timeoutMs?: number): string {
  const bound = timeoutMs ? { timeout: timeoutMs } : {};
  const remotes = execFileSync('git', ['-C', repoPath, 'remote'], { encoding: 'utf8', stdio: 'pipe', ...bound }).split(
    '\n',
  );
  if (!remotes.includes('origin')) return defaultBranch;
  execFileSync('git', ['-C', repoPath, 'fetch', '--quiet', 'origin', defaultBranch], {
    stdio: 'pipe',
    env: gitCommandEnv(),
    ...bound,
  });
  return `origin/${defaultBranch}`;
}

/**
 * B-383: git in a job's worktree after the agent ran. The worktree's files are the agent's, its `.git` file and its admin
 * folder's `commondir` too (the sandbox lets a job write there): git is pointed at the repository's own Git folders, not
 * at what they name, no hook, fsmonitor or signing runs, and only PATH and HOME come from NERV's environment. As B-376's
 * push path (#1661): the common folder is the checkout's `.git` folder itself, never found through git, which would
 * follow a `commondir` the job planted there; a repository that reads per-worktree config, which the job could write,
 * is refused, and git does not recurse into a submodule the job wrote into the index.
 */
function worktreeGit(repoPath: string, worktreePath: string): (...args: string[]) => string {
  const common = join(resolve(repoPath), '.git');
  if (!existsSync(common) || !statSync(common).isDirectory())
    throw new Error(`${repoPath} has no .git folder, so its Git folder cannot be named`);
  const worktreeConfig = execFileSync(
    'git',
    ['config', '--file', join(common, 'config'), '--type=bool', '--default=false', 'extensions.worktreeConfig'],
    { encoding: 'utf8', stdio: 'pipe' },
  ).trim();
  if (worktreeConfig === 'true')
    throw new Error(`${repoPath} sets extensions.worktreeConfig, which the job could write`);
  const gitDir = join(common, 'worktrees', worktreePath.split(/[\\/]/).pop()!);
  const { PATH, HOME } = gitCommandEnv();
  const env = { PATH, HOME, GIT_DIR: gitDir, GIT_COMMON_DIR: common, GIT_WORK_TREE: worktreePath };
  const safe = [
    'core.hooksPath=/dev/null',
    'core.fsmonitor=false',
    'core.untrackedCache=false',
    'diff.ignoreSubmodules=all',
    'commit.gpgsign=false',
  ];
  return (...args) =>
    execFileSync('git', [...safe.flatMap((c) => ['-c', c]), ...args], {
      cwd: worktreePath,
      encoding: 'utf8',
      stdio: 'pipe',
      env,
    }).trim();
}

/**
 * B-383: a run that failed after it began (a timeout, an SDK error) keeps its work: whatever the agent left uncommitted
 * is committed on the job branch as work in progress, never pushed. Returns what the job's detail says about it.
 */
function keepWork(repoPath: string, worktreePath: string, branch: string, timedOut: boolean): string {
  const where = `branch ${branch}, worktree ${worktreePath}`;
  const message = `WIP: job ${timedOut ? 'timed out' : 'failed'}`;
  try {
    const run = worktreeGit(repoPath, worktreePath);
    // The admin folder's HEAD is the agent's to write as well: commit only on the job's own branch.
    if (run('symbolic-ref', 'HEAD') !== `refs/heads/${branch}`) throw new Error(`HEAD is not ${branch}`);
    if (!run('status', '--porcelain')) return `No uncommitted work was left (${where}).`;
    run('add', '-A');
    run('commit', '--no-verify', '-q', '-m', message);
    return `The work in progress is committed as "${message}" (${where}); nothing was pushed.`;
  } catch (e) {
    const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
    return `The work in progress could not be committed (${why}): it stays uncommitted in ${where}.`;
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
  options: { signal?: AbortSignal; startRef?: string; onOutput?: (chunk: string) => void; route?: CodingRoute } = {},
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
  if (options.route) admitCodingRoute(repoPath, request.prompt, options.route);
  const worktreesDir = join(dirname(repoPath), `${repoPath.split(/[\\/]/).pop()}.worktrees`);
  const worktreePath = join(worktreesDir, `job-${safeJobId}`);
  const branch = `coding/${safeJobId}`;
  // B-387-T02: a job the runner refuses (the API-credit cap) leaves no worktree or branch behind.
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
    };
  mkdirSync(worktreesDir, { recursive: true });

  if (!existsSync(worktreePath)) {
    const startRef = options.startRef ?? freshDefaultRef(repoPath, repo.defaultBranch);
    execFileSync('git', ['-C', repoPath, 'worktree', 'add', '-b', branch, worktreePath, startRef], {
      stdio: 'pipe',
      env: gitCommandEnv(),
    });
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  // B-389: a Codex or OpenCode agent is not sandboxed like a Claude one and could plant a program in the repository's
  // shared Git config (core.fsmonitor, gpg.program, …) that NERV's own git commands then run: it is put back first.
  const sharedConfig = join(
    resolve(
      repoPath,
      execFileSync('git', ['-C', repoPath, 'rev-parse', '--git-common-dir'], {
        encoding: 'utf8',
        stdio: 'pipe',
        env: gitCommandEnv(),
      }).trim(),
    ),
    'config',
  );
  const savedConfig = readFileSync(sharedConfig);
  const configChanged = () => {
    if (existsSync(sharedConfig) && readFileSync(sharedConfig).equals(savedConfig)) return false;
    writeFileSync(sharedConfig, savedConfig);
    return true;
  };
  const CONFIG_CHANGED = "The job changed the repository's shared Git config; NERV put it back and failed the job.";

  try {
    let out: CodingJobAgentOutput;
    try {
      out = await runner(worktreePath, request.prompt, controller.signal, options.onOutput);
    } catch (err) {
      if (configChanged()) throw new Error(CONFIG_CHANGED);
      throw err;
    }
    if (configChanged())
      return {
        status: 'failed',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: summarizeWorktreeDiff(repoPath, worktreePath),
        testResult: { passed: false, summary: CONFIG_CHANGED },
        spend: { tokens: out.tokens, costUsd: out.costUsd },
      };
    if (controller.signal.aborted) {
      return {
        status: 'cancelled',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: summarizeWorktreeDiff(repoPath, worktreePath),
        testResult: { passed: false, summary: 'Cancelled before completion' },
        spend: { tokens: out.tokens, costUsd: out.costUsd },
      };
    }
    return {
      status: out.notStarted ? 'not_started' : 'completed',
      repoId: repo.id,
      worktreePath,
      branch,
      diffSummary: summarizeWorktreeDiff(repoPath, worktreePath),
      testResult: { passed: out.testPassed, summary: out.testSummary },
      spend: {
        tokens: out.tokens,
        costUsd: out.costUsd,
        ...(out.unsettledUsd === undefined ? {} : { unsettledUsd: out.unsettledUsd }),
      },
      ...(out.limit ? { limit: out.limit } : {}),
    };
  } catch (err) {
    if (controller.signal.aborted) {
      return {
        status: 'cancelled',
        repoId: repo.id,
        worktreePath,
        branch,
        diffSummary: summarizeWorktreeDiff(repoPath, worktreePath),
        testResult: { passed: false, summary: 'Cancelled; worktree preserved for inspection' },
        spend: err instanceof CodingAgentError ? err.spend : { tokens: 0, costUsd: 0 },
      };
    }
    const why = err instanceof Error ? err.message : String(err);
    const diffSummary = summarizeWorktreeDiff(repoPath, worktreePath);
    return {
      status: 'failed',
      repoId: repo.id,
      worktreePath,
      branch,
      diffSummary,
      testResult: {
        passed: false,
        summary: `${why}. ${keepWork(repoPath, worktreePath, branch, /timed out after \d+ ms/.test(why))}`,
      },
      spend: err instanceof CodingAgentError ? err.spend : { tokens: 0, costUsd: 0 },
      error: why,
    };
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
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
  options: { signal?: AbortSignal; startRef?: string } = {},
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
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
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
    stat: run(['diff', '--stat', `${base}...${head}`]),
    head,
  };
}
