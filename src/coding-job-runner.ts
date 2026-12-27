import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { CODING_AGENTS, isCodingAgent, isLocalModel, type CodingJobAgent } from './coding-agents.ts';
import {
  jobBranchCommits,
  jobBranchWork,
  jobWorkState,
  runCodingJobInWorktree,
  isTestOnlyStep,
  testFirstRefusal,
  type AllowedCodingRepo,
  type CodingJobAgentRunner,
  type CodingJobResult,
  type CodingRoute,
  type JobWorkState,
} from './coding-job.ts';
import { actorLine, codingJobActor, type Actor } from './actor.ts';
import { leaveOwnerCheck } from './design-doc-check.ts';
import { CodingJobHistory, type CodingRun, type CodingRunEnd } from './coding-job-history.ts';
import { CodingJobSteps, MAX_CODING_STEPS, runCodingJobSteps } from './coding-job-steps.ts';
import { EvaDrainingError, EvaJobs, EvaLockedError } from './eva-jobs.ts';
import type { GhRun } from './released-prerequisites.ts';
import { JobNeighbours } from './job-neighbours.ts';
import { ADD_ONLY_FILES, jobWaitText } from './job-rules.ts';
import { SDK_MODELS } from './claude-sdk-runner.ts';
import { codingJobWorktree, defaultGh, findCodingJob, type GhRunner } from './coding-job-view.ts';
import {
  JobOutput,
  outputPart,
  wentOn,
  type CodingJobRetry,
  type CodingJobSummary,
  type OutputRead,
} from './coding-job-output.ts';
export type { CodingJobSummary } from './coding-job-output.ts';
import { JobEventParser, JobEvents, parseRunnerEvents, type JobActionsRead } from './job-events.ts';
import { beginUsage, finishUsage, type AgentUsage, type UsageJob, type UsageOutcome } from './coding-usage.ts';
import { NEEDS_ATTENTION, promptHash, type SessionLimitResumes } from './session-limit-resume.ts';
import { transaction } from './sqlite-transaction.ts';
import { classifyRunFailure } from './queue-health.ts';
import type { JobEnd } from './queue-grants.ts';
import {
  gatePackage,
  parsePackageRequest,
  readKnownPackages,
  type GateVerdict,
  type PackageRequest,
} from './package-request.ts';
import { installApprovedPackage, type InstallInput, type InstallOutcome } from './package-install.ts';
import { settledLine, type CodingJobLine, type CodingJobNotice, type CodingJobOutcome } from './coding-job-notice.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { stepFile } from './step-file.ts';

/**
 * F-090-T07: a coding job started from NERV (docs/decisions/coding-jobs.md). The tool `coding.start_job` only reaches
 * this after the owner's approval card. Starting writes an EVA receipt that holds a place in the repository (F-239: as
 * many at once as `jobsPerRepo`, never two of one record, area or file; a job id never runs twice), then the agent runs
 * in the background in a fresh worktree; the outcome closes the receipt and lands in the owner's inbox. Pushing stays `coding.push_pr`.
 */
export interface CodingJobStart {
  repoId: string;
  agent: CodingJobAgent;
  prompt: string;
  model?: string;
  stepId?: string;
  /** F-173-T04: who the job acts for: `owner` (the default) or the queue that started it (`queue 2`). */
  onBehalfOf?: string;
  /** F-249: the owner asked for changes on the job, so its failure is the owner's to hear, also on a queue's job. */
  byOwner?: boolean;
  /** F-128-T02: a job longer than one step: each runs in a fresh session from the handoffs persisted before it. */
  steps?: string[];
  /** F-223-T03: the lane that covered this start, and the commit its checks were made at (the worktree starts there). */
  laneId?: string;
  startRef?: string;
}

/** B-614: what a run that goes on after its usage limit starts from, as NERV wrote it down at the limit. */
interface JobResume extends JobWorkState {
  sessionId: string;
}

/** What `launch` is given beside the start itself. */
type JobLaunch = CodingJobStart & {
  jobId: string;
  runId: string;
  stepped?: boolean;
  /** The task, without what a restart adds to it; of a run that goes on after a limit, what its session was told. */
  basePrompt?: string;
  resumes?: JobResume;
  /** B-614: what the job had used of its spending limit when this run began; only once it went on after a usage limit. */
  spentUsd?: number;
  /** B-614: the job's runs that this one goes on from without anyone asking: a Stop of one of them ends this one too. */
  goesOnFrom?: readonly string[];
  /** F-239-T02: it starts in the moment its last run ended, in the place that one held. */
  goesOnInPlace?: boolean;
};

/** B-614: the job cannot go on: its folder is gone, its work was changed meanwhile, its spending limit is used up. */
export class NotResumedError extends Error {}

/** B-614: a job with less than this left of its spending limit does not go on. */
export const MIN_LEFT_USD = 0.01;
const COST_UNKNOWN = 'what it has cost so far is not known';
const LIMIT_USED_UP = 'its spending limit is used up';
const RESUME_PROMPT = 'Your usage limit has reset. Continue the interrupted task from where you stopped.';

/** F-223-T03: how a job ended, for its lane. */
export interface CodingJobEnd {
  runId: string;
  repoId: string;
  stepId: string | null;
  laneId?: string;
  startRef?: string;
  result?: CodingJobResult;
  error?: string;
}

/** F-224: the `coding.push_pr` card a finished job proposes; the owner's approval still decides the push. */
export interface CodingPrProposal {
  jobId: string;
  args: {
    worktreePath: string;
    branch: string;
    baseBranch: string;
    title: string;
    body: string;
    diffSummary: string;
    head: string;
  };
  /**
   * B-450: the job's inbox line, written once its PR is known: its card waits, a queue grant opened it (or did not),
   * or the branch already had one.
   */
  line?: CodingJobLine;
}

/** F-228-T05: the `coding.install_package` card: what the owner sees and what the install is bound to. */
export interface PackageCard {
  runId: string;
  jobId: string;
  repoId: string;
  branch: string;
  name: string;
  version: string;
  dev: boolean;
  why: string;
}

export interface CodingJobDeps {
  db: DatabaseSync;
  /** B-598-T02: whether a request's text holds a secret, one the owner answered with included: such a task is not kept. */
  hidesIn?: (sortieId: string, text: string) => boolean;
  allowlist: () => readonly AllowedCodingRepo[];
  /**
   * The agent's runner. F-185-T20: `queue` is the queue that started the job, whose MCP server its agent gets;
   * F-223-T03: `laneId` is the lane that covered the start.
   */
  runnerFor: (
    agent: CodingJobAgent,
    model?: string,
    /** B-614: `resume`: the session it goes on with; `spentUsd`: what the job has used of its limit before. */
    context?: { queue?: number; step?: string; laneId?: string; resume?: string; spentUsd?: number },
  ) => CodingJobAgentRunner;
  /** F-239-T02: how many jobs may run in one repository at once (absent: 1), and the files two may both change. */
  jobsPerRepo?: () => number;
  addOnlyFiles?: () => readonly string[];
  /** GitHub, asked which files a step's earlier PRs changed; tests pass a stand-in. */
  neighbourGh?: GhRun;
  /** NERV's data folder, for what a job's start keeps there (`runCodingJobInWorktree`). */
  dataDir?: string;
  /** F-223-T03: every end of a job, after its receipt is closed (the lane counts it). */
  onEnded?: (end: CodingJobEnd) => void;
  /** Writes one line to the owner's inbox; F-173-T04: with the job's actor when a job wrote it. */
  /** `level` only where the notice's own (`codingNoticeLevel`) does not say it. */
  notify: (message: string, actor?: Actor, notice?: CodingJobNotice, level?: NoticeLevel) => void;
  /** F-090-T12: runs `gh` for the job's PR (tests pass a fake); the owner's login, read and review only. */
  gh?: GhRunner;
  /** F-090-T14: the F-090-T04 resume path a job stopped at its usage limit is handed to, once. */
  sessionLimits?: SessionLimitResumes;
  /** B-614: the spending limit of a claude job; one that used it up is promised nothing. */
  jobLimitUsd?: () => number;
  /** B-614: why no job goes on by itself just now (low disk), or undefined. */
  holdResume?: () => string | undefined;
  /** F-228-T03: `name@version` packages the owner pre-approves besides those his other repositories use. */
  packageAllowlist?: () => readonly string[];
  /** F-228-T04: the install outside the sandbox (tests point it at a registry on loopback). */
  installPackage?: (input: InstallInput) => Promise<InstallOutcome>;
  /** F-228-T05: makes the owner's card for an unknown package; absent, the owner is told in the inbox only. */
  requestPackageApproval?: (card: PackageCard) => void;
  /** F-185-T04: hears each run's end (completed: ended; anything else: failed, with why), so a queue job's row ends. */
  onJobEnd?: (runId: string, state: 'ended' | 'failed', reason: string, end?: JobEnd, agent?: string) => void;
  /** B-614: the owner stopped a job that waited for its usage limit, or ran it again: a queue's step is his now. */
  onTakenOver?: (jobId: string) => void;
  /**
   * F-128-T04: the context window each job is admitted against (config first, then the model's reported length);
   * undefined refuses the job. Absent, jobs run unadmitted (tests that do not exercise admission).
   */
  contextWindow?: (
    agent: CodingJobAgent,
    model: string | undefined,
    signal: AbortSignal,
  ) => Promise<number | undefined>;
  /** F-224: makes the job's Open PR card (once per job); absent, the owner opens it from the job view. */
  proposePr?: (proposal: CodingPrProposal) => void;
  /**
   * F-166-T27: the private work-usage store (the reader's own path, `workUsageStore()`) a Claude or Codex job writes its
   * token counts to when it ends. Absent, nothing is recorded (tests that do not exercise it use a throwaway store).
   */
  usageStore?: () => string;
}

/** F-228: how many times one job is restarted after a package install. */
const MAX_PACKAGE_RESTARTS = 3;

/**
 * F-090-T14: OpenCode talks to Ollama directly, so the brain's per-model budget never sees its calls. A job on a local
 * model writes its lease here for its whole run; the service reads it before each model call and the brain counts it.
 * Operational state only: a lease dies with its job, and a service start clears what a crash left.
 */
const LEASES_SCHEMA = `CREATE TABLE IF NOT EXISTS coding_model_leases(
  job_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  started TEXT NOT NULL)`;

/** F-226: a coding job's time limit; the update's drain waits at most this long after the newest job started. */
export const CODING_JOB_TIMEOUT_MS = 30 * 60_000;

/** B-450: a backlog step's title; undefined when it cannot be read. */
function stepTitle(repoPath: string, stepId: string): string | undefined {
  const title = stepFile(repoPath, stepId)?.title;
  return typeof title === 'string' ? title : undefined;
}

/** B-551-T01: the files a backlog step names; none when it cannot be read. */
function stepResources(repoPath: string, stepId: string): string[] {
  const resources = stepFile(repoPath, stepId)?.resources;
  return Array.isArray(resources) ? resources.filter((r) => typeof r === 'string') : [];
}

/** The newest jobs whose output the service keeps for the dashboard. */
const KEEP_RECENT = 20;
/** `POST /api/actions` takes 8 KB, and what it takes to start a job again goes through it. */
const RETRY_BYTES = 7.5 * 1024;
/** F-216-T06: how often a running job's new actions and output are written: a stop loses at most this. */
const WRITE_EVERY_MS = 5000;

const STEP_ID = /^[A-Z]-\d{3}(-T\d{2})?$/;
const ON_BEHALF_OF = /^(owner|queue \d{1,2})$/;

/**
 * F-221-T01: why a run ended, from the result's own fields: a limit whose session resumes itself (handed off, not a
 * needs-attention), a limit, a stop, or the runner's error; never the agent's summary.
 */
function jobEnd(agent: string, res: CodingJobResult, limited: string | undefined): JobEnd {
  if (res.limit) {
    const resetAt = new Date(res.limit.resetAt).toISOString();
    return { cause: limited && !limited.startsWith(NEEDS_ATTENTION) ? 'session-resume' : 'quota', resetAt };
  }
  if (res.status === 'cancelled') return { cause: 'cancelled' };
  if (res.reachedLimit) return { cause: 'use-limit' };
  if (res.dayCredit) return { cause: 'day-credit' };
  if (res.status === 'failed') return { cause: classifyRunFailure(agent, res.error ?? '').cause };
  return {};
}

/** F-216-T08: what a run came to, for its row in the history. */
function jobCameTo(
  res: CodingJobResult,
  detail: string,
  sentBack: string | null,
  work: Awaited<ReturnType<typeof jobBranchWork>> | undefined,
  /** The commit the job's run before this one left. */
  before: string | undefined,
): CodingRunEnd {
  const idle = work && (!work.commits || work.head === before) && res.diffSummary === '(no changes)';
  const result =
    res.limit || res.status === 'cancelled'
      ? 'stopped'
      : res.status !== 'completed' || sentBack || !res.testResult.passed
        ? 'failed'
        : idle
          ? 'no-changes'
          : 'finished';
  // The branch does not hold work nobody committed: a job that left some has not changed "0 files".
  const uncounted =
    res.diffSummary !== '(no changes)' &&
    !res.leftover?.startsWith('The work in progress is committed as ') &&
    (res.status !== 'completed' || !work?.files);
  const reason = res.leftover ? detail.replace(` ${res.leftover}`, '') : detail;
  return {
    state: res.limit ? 'failed' : res.status,
    result,
    detail: res.limit ? `Usage limit. ${reason}` : (sentBack ?? reason),
    leftover: res.leftover,
    tokens: res.spend.tokens,
    costUsd: res.spend.costUsd,
    ...(work ? { pushed: work.pushed, head: work.head } : {}),
    ...(work && !uncounted ? { filesChanged: work.files, lines: work.lines } : {}),
  };
}

export class CodingJobs {
  private readonly jobs: EvaJobs;
  private readonly plans: CodingJobSteps;
  private readonly history: CodingJobHistory;
  private readonly runs = new Map<string, Promise<CodingJobResult | undefined>>();
  /** F-090-T10: live output and a short summary of the newest jobs this service ran (operational, in memory). */
  private readonly controllers = new Map<string, AbortController>();
  /** B-614: `JobLaunch.goesOnFrom` of the runs that have not ended; of one that waits, the database has it. */
  private readonly goesOnFrom = new Map<string, readonly string[]>();
  private readonly recent = new Map<string, { summary: CodingJobSummary; output: JobOutput; events: JobEvents }>();
  private readonly deps: CodingJobDeps;
  private readonly packageRestarts = new Map<string, number>();
  /** F-228-T05: finished runs whose unknown package waits for the owner's card, by run id (in memory). */
  private readonly waitingPackages = new Map<
    string,
    {
      input: JobLaunch;
      res: CodingJobResult;
      pkg: PackageRequest;
      sortieId: string;
      /** The job's own line (B-450 notice), so a refusal tells the job, not only the inbox. */
      tell: (outcome: CodingJobOutcome, text: string) => CodingJobNotice;
    }
  >();
  /** F-239-T02: whether a job may start beside the ones that run in its repository. */
  readonly neighbours: JobNeighbours;
  constructor(deps: CodingJobDeps) {
    this.deps = deps;
    this.neighbours = new JobNeighbours({
      db: deps.db,
      repo: (id) => deps.allowlist().find((r) => r.id === id),
      limit: () => deps.jobsPerRepo?.() ?? 1,
      addOnlyFiles: () => deps.addOnlyFiles?.() ?? ADD_ONLY_FILES,
      areas: (repo, step) => {
        const { areas } = (stepFile(repo.localPath, step) ?? {}) as { areas?: unknown };
        return Array.isArray(areas) ? areas.filter((a) => typeof a === 'string') : [];
      },
      ...(deps.neighbourGh ? { gh: deps.neighbourGh } : {}),
    });
    this.jobs = new EvaJobs(deps.db);
    this.plans = new CodingJobSteps(deps.db);
    this.history = new CodingJobHistory(deps.db);
    deps.db.exec(LEASES_SCHEMA);
    // No job outlives the process that ran it: leases left by a stopped service hold nothing.
    deps.db.exec('DELETE FROM coding_model_leases');
  }

  /**
   * F-216-T01, F-216-T02: a run's typed actions that are new or changed after a cursor, bounded and redacted; a runner
   * whose stream is not parsed has none, with the reason, and its raw output stays. Undefined for an unknown job.
   */
  actions(runId: string, after: number): JobActionsRead | undefined {
    const job = this.recent.get(runId);
    // F-216-T06: one from before this start, or older than the newest: what was kept of it.
    if (!job) return this.history.actions(runId, after);
    const { reason } = parseRunnerEvents(job.summary.agent, []);
    return { ...job.events.since(after), ...(reason ? { reason } : {}) };
  }

  /** F-090-T14: local model slots held by running coding jobs, per model. */
  modelLeases(): Record<string, number> {
    const rows = this.deps.db.prepare('SELECT model, COUNT(*) AS n FROM coding_model_leases GROUP BY model').all() as {
      model: string;
      n: number;
    }[];
    return Object.fromEntries(rows.map((r) => [r.model, Number(r.n)]));
  }

  /**
   * A limited Claude job: recorded once, to go on after the reset (B-614: as a run of its own, `resumeLimited`); the same
   * session limited again needs attention. A job that cannot go on is told so here, never promised first.
   */
  private async handOff(
    input: JobLaunch,
    sortieId: string,
    res: CodingJobResult,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const jobId = input.runId;
    const limits = this.deps.sessionLimits;
    if (!res.limit || !limits || signal.aborted) return undefined;
    const queued = /^queue /.test(input.onBehalfOf ?? '') && !input.byOwner;
    const after = queued ? 'the queue starts the step again in a new session' : 'ask for changes on its page to go on';
    if (input.spentUsd !== undefined || limits.list().some((r) => r.target.sessionId === res.limit!.sessionId))
      return `${NEEDS_ATTENTION}: coding job ${jobId} hit its usage limit again on session ${res.limit.sessionId}; it is not resumed a second time. After the reset ${after}.`;
    const no = (why: string) =>
      `${NEEDS_ATTENTION}: coding job ${jobId} stopped at its usage limit and does not go on by itself: ${why}. After the reset (${new Date(res.limit!.resetAt).toISOString()}) ${after}.`;
    if (input.stepped) return no('a job with several steps cannot go on inside one');
    if (res.spend.costUnknown) return no(COST_UNKNOWN);
    if (this.left(res.spend.costUsd) < MIN_LEFT_USD) return no(LIMIT_USED_UP);
    // Only a queue's first run has a row that its queue starts again.
    if (queued && input.runId !== input.jobId) return no('it had been started again after a package was installed');
    try {
      const work = await jobWorkState(res.worktreePath, this.deps.dataDir);
      if (signal.aborted) return undefined;
      limits.record({
        agent: 'claude',
        sessionId: res.limit.sessionId,
        repoPath: res.worktreePath,
        branch: res.branch,
        resetAt: res.limit.resetAt,
        job: {
          ...work,
          jobId: input.jobId,
          runId: input.runId,
          ...(input.goesOnFrom ? { goesOnFrom: input.goesOnFrom } : {}),
          told: promptHash(input.prompt),
          sortieId,
          byQueue: queued,
          spentUsd: res.spend.costUsd,
        },
      });
      return `Coding job ${jobId} stopped at its usage limit; session ${res.limit.sessionId} resumes once after its limit resets (${new Date(res.limit.resetAt).toISOString()}).`;
    } catch (e) {
      return no(`it could not be recorded (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
    }
  }

  /** B-614: what is left of a job's spending limit. */
  private left(spentUsd: number): number {
    return (this.deps.jobLimitUsd?.() ?? Infinity) - spentUsd;
  }

  /**
   * B-614: a job stopped at its usage limit goes on once, in its own session and worktree, as a new run of the same job:
   * the agent, model, sandbox, command check and environment of any run, the repository lock and an update's drain, and
   * what is left of its spending limit. The session, commit and files come from NERV's database, never from the worktree.
   * Throws NotResumedError when it cannot, EvaLockedError or EvaDrainingError when it must wait. `prompt`: what its
   * session was told, for a start of its own later (after a package install); else the one NERV kept, if it could.
   */
  resumeLimited(jobId: string, now = Date.now(), prompt?: string): { jobId: string; runId: string } {
    const isWait = (e: unknown) => e instanceof EvaLockedError || e instanceof EvaDrainingError;
    const started = this.deps.sessionLimits?.startJob(
      jobId,
      (job, target) => {
        const first = this.history.firstOf(jobId);
        if (!first || first.agent !== 'claude') throw new NotResumedError('NERV does not know how it was started');
        if (this.repoPath(first.repoId) === undefined)
          throw new NotResumedError(`${first.repoId} is no longer in the owner's coding allowlist`);
        if (!this.hasFolder(first)) throw new NotResumedError('its folder is gone');
        if (this.history.merged(jobId)) throw new NotResumedError('its pull request is merged');
        const runId = `${jobId}-l${randomUUID().slice(0, 4)}`;
        const basePrompt = prompt ?? this.history.promptOf(job.runId);
        this.launch(
          {
            repoId: first.repoId,
            agent: 'claude',
            prompt: RESUME_PROMPT,
            ...(basePrompt === undefined ? {} : { basePrompt }),
            ...(first.model ? { model: first.model } : {}),
            ...(first.stepId ? { stepId: first.stepId } : {}),
            ...(first.actor ? { onBehalfOf: first.actor.onBehalfOf } : {}),
            ...(job.byQueue ? {} : { byOwner: true }),
            jobId,
            runId,
            resumes: { sessionId: target.sessionId, head: job.head, files: job.files },
            spentUsd: job.spentUsd,
            goesOnFrom: [...(job.goesOnFrom ?? []), job.runId],
          },
          job.sortieId,
        );
        return { jobId, runId };
      },
      isWait,
      now,
    );
    if (!started) throw new NotResumedError('no session of it waits to go on');
    return started;
  }

  /** B-614: only a claude session goes on after a limit; of any other the owner reads at once what follows. */
  private afterLimit(input: CodingJobStart, res: CodingJobResult): string {
    if (jobEnd(input.agent, res, undefined).cause !== 'quota') return '';
    const queued = /^queue /.test(input.onBehalfOf ?? '') && !input.byOwner;
    return ` It is at its usage limit, and this ${input.agent} session does not go on by itself; after the reset ${
      queued ? 'the queue starts the step again in a new session' : 'ask for changes on its page to go on'
    }.`;
  }

  /** B-614: a job of the owner's own whose limit has reset goes on, or waits for the next pass; the pass tells why not. */
  resumeDue(jobId: string, now = Date.now()): void {
    if (this.deps.holdResume?.()) return;
    try {
      this.resumeLimited(jobId, now);
    } catch {
      /* Recorded with the job's one attempt, which waits again or is over. */
    }
  }

  /** B-614: the work is as the limited run left it; whoever changed it meanwhile decides how it goes on. */
  private async unchanged(repoId: string, jobId: string, resumes: JobResume): Promise<void> {
    const now = await jobWorkState(codingJobWorktree(this.repoPath(repoId)!, jobId), this.deps.dataDir).catch(
      (e: unknown) => {
        const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
        throw new NotResumedError(`its work could not be compared (${why})`);
      },
    );
    if (now.head !== resumes.head) throw new NotResumedError('its branch has another commit than at the limit');
    if (now.files !== resumes.files) throw new NotResumedError('its files were changed since the limit');
  }

  start(input: CodingJobStart, sortieId: string): { jobId: string; repoId: string; agent: string; state: 'running' } {
    if (!isCodingAgent(input.agent)) throw new Error(`agent must be ${CODING_AGENTS.join(', ')}.`);
    if (input.agent === 'opencode' && !isLocalModel(input.model ?? ''))
      throw new Error('An opencode job needs a local model name.');
    // F-213-T02: an API-credit job names its model (Sonnet unless the owner picks Haiku), so the job view shows it.
    if (input.agent === 'claude-sdk') {
      input = { ...input, model: input.model ?? SDK_MODELS[0] };
      if (!(SDK_MODELS as readonly string[]).includes(input.model!))
        throw new Error(`A claude-sdk job runs on Sonnet or Haiku: ${SDK_MODELS.join(' or ')}.`);
    }
    if (
      input.laneId !== undefined &&
      ((input.agent !== 'claude-sdk' && input.agent !== 'opencode') || !input.startRef || !input.stepId)
    )
      throw new Error('A lane job runs on claude-sdk or opencode, for a step, from the commit its lane checked.');
    if (input.stepId !== undefined && !STEP_ID.test(input.stepId))
      throw new Error(
        'stepId must be a backlog step id: a letter, a dash, three digits, optionally -T and two digits.',
      );
    if (input.onBehalfOf !== undefined && !ON_BEHALF_OF.test(input.onBehalfOf))
      throw new Error('onBehalfOf must be owner or a queue name such as "queue 2".');
    const repo = this.deps.allowlist().find((r) => r.id === input.repoId);
    if (!repo)
      throw new Error(`Repository "${input.repoId}" is not in the owner's coding allowlist (config codingRepos).`);
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('A coding job needs a prompt.');
    const steps = input.steps?.map((s) => (typeof s === 'string' ? s.trim() : ''));
    if (steps && (!steps.length || steps.length > MAX_CODING_STEPS || steps.some((s) => !s)))
      throw new Error(`steps must list 1 to ${MAX_CODING_STEPS} step instructions, none empty.`);
    const jobId = `${(input.stepId ?? 'job').toLowerCase()}-${randomUUID().slice(0, 8)}`;
    if (steps)
      this.plans.plan(
        {
          jobId,
          repoId: repo.id,
          agent: input.agent,
          model: input.model ?? null,
          stepId: input.stepId ?? null,
          prompt,
        },
        steps,
      );
    this.launch({ ...input, prompt, repoId: repo.id, jobId, runId: jobId, stepped: !!steps }, sortieId);
    return { jobId, repoId: repo.id, agent: input.agent, state: 'running' };
  }

  /** The first run of a job that can be asked for changes now; throws why it cannot. */
  changeable(jobId: string): CodingJobSummary {
    // F-216-T11: also a job from before this start, from its row in the history.
    const first =
      [...this.recent.values()].find((r) => r.summary.worktreeJob === jobId)?.summary ?? this.history.firstOf(jobId);
    if (!first) throw new Error(`Coding job ${jobId} is not known; start a new job.`);
    if (this.runningOn(jobId)) throw new Error(`Coding job ${jobId} is still running; stop it or wait.`);
    // Without its folder the runner would make a new one from the default branch, without the work done so far.
    if (!this.hasFolder(first)) throw new Error(`Coding job ${jobId} has no folder any more; start a new job.`);
    if (this.history.merged(jobId))
      throw new Error(`The pull request of coding job ${jobId} is merged; start a new job.`);
    return first;
  }

  /**
   * F-090-T12: ask for changes: the owner's prompt runs again in the job's own worktree and branch (a new run with its
   * own receipt, the same repository lock), with the job's agent and model.
   */
  followUp(
    input: { jobId: string; prompt: string },
    sortieId: string,
  ): { jobId: string; runId: string; state: 'running' } {
    const first = this.changeable(input.jobId);
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error('Asking for changes needs a prompt.');
    const runId = `${input.jobId}-c${randomUUID().slice(0, 4)}`;
    this.launch(
      {
        repoId: first.repoId,
        agent: first.agent as CodingJobAgent,
        prompt,
        ...(first.model ? { model: first.model } : {}),
        ...(first.stepId ? { stepId: first.stepId } : {}),
        ...(first.actor ? { onBehalfOf: first.actor.onBehalfOf } : {}),
        byOwner: true,
        jobId: input.jobId,
        runId,
      },
      sortieId,
    );
    return { jobId: input.jobId, runId, state: 'running' };
  }

  /**
   * F-128-T02: runs a stepped job's remaining steps in a new run, from the handoffs persisted before it (after a NERV
   * restart, or once a parked step is answered). A step that ran is never run again.
   */
  resume(jobId: string, sortieId: string): { jobId: string; runId: string; state: 'running' } {
    const plan = this.plans.find(jobId);
    if (!plan) throw new Error(`Coding job ${jobId} has no step plan to resume.`);
    if (this.runningOn(jobId)) throw new Error(`Coding job ${jobId} is still running; stop it or wait.`);
    if (!this.plans.steps(jobId).some((s) => s.state === 'pending' || s.state === 'running'))
      throw new Error(`Coding job ${jobId} has no step left to run.`);
    const runId = `${jobId}-r${randomUUID().slice(0, 4)}`;
    this.launch(
      {
        repoId: plan.repoId,
        agent: plan.agent as CodingJobAgent,
        prompt: plan.prompt,
        ...(plan.model ? { model: plan.model } : {}),
        ...(plan.stepId ? { stepId: plan.stepId } : {}),
        jobId,
        runId,
        stepped: true,
      },
      sortieId,
    );
    return { jobId, runId, state: 'running' };
  }

  /**
   * F-090-T12: stops a running job (its whole process group); the result is cancelled, never retried. With `runId` only
   * that run (F-216-T10): the page of an ended run must not stop the job's next one, and a first run has its job's id.
   * B-614: a job that waits for its usage limit does not go on (`goesOn: false`); one that went on from that run by
   * itself is stopped, because the owner's yes can come after the reset.
   */
  stop(jobId: string, runId?: string): { jobId: string; stopping: string[]; goesOn?: false } {
    const running = [...this.recent.values()].filter(
      (r) =>
        r.summary.state === 'running' &&
        (r.summary.jobId === jobId || r.summary.worktreeJob === jobId) &&
        (!runId || r.summary.jobId === runId || !!this.goesOnFrom.get(r.summary.jobId)?.includes(runId)),
    );
    if (!running.length) {
      const waiting = this.deps.sessionLimits?.waiting(jobId);
      if (
        waiting &&
        (!runId || runId === waiting.runId || waiting.goesOnFrom.includes(runId)) &&
        this.takeOver(waiting.jobId, 'the owner stopped it')
      ) {
        this.tellStopped(waiting);
        return { jobId, stopping: [], goesOn: false };
      }
      throw new Error(`Coding job ${runId ?? jobId} is not running.`);
    }
    for (const r of running) this.controllers.get(r.summary.jobId)?.abort();
    return { jobId, stopping: running.map((r) => r.summary.jobId) };
  }

  /** B-614: the inbox said that the job resumes; its newest line says that it does not. */
  private tellStopped({ jobId, runId }: { jobId: string; runId: string }): void {
    const first = this.history.firstOf(jobId);
    const line = `Coding job ${runId} was stopped: it does not go on after its usage limit. Its work is on its branch and in its folder.`;
    const notice: CodingJobNotice | undefined = first && {
      outcome: 'stopped',
      jobId: runId,
      repoId: first.repoId,
      ...(first.stepId ? { stepId: first.stepId } : {}),
      ...(first.title ? { title: first.title } : {}),
      summary: line,
    };
    this.deps.notify(line, undefined, notice, 'info');
  }

  /** B-614: the job does not go on by itself after its usage limit; a queue's step is the owner's. */
  private takeOver(jobId: string, why: string): boolean {
    return transaction(this.deps.db, () => {
      const dropped = this.deps.sessionLimits?.dropJob(jobId, why) ?? false;
      this.deps.onTakenOver?.(jobId);
      return dropped;
    });
  }

  /** F-090-T12: approves the job's PR with the owner's gh login; merging stays merge-when-green, never a tool here. */
  approvePr(jobId: string): { jobId: string; approved: string } {
    const location = findCodingJob(this.deps.allowlist(), jobId);
    if (!location) throw new Error(`Coding job ${jobId} has no worktree on this base.`);
    (this.deps.gh ?? defaultGh)(['pr', 'review', location.branch, '--approve'], location.repoPath);
    return { jobId, approved: location.branch };
  }

  /** F-128-T04: the route a job is admitted against; a window no source knows refuses the job, naming the setting. */
  private async routeFor(
    agent: CodingJobAgent,
    model: string | undefined,
    signal: AbortSignal,
  ): Promise<CodingRoute | undefined> {
    if (!this.deps.contextWindow) return undefined;
    const contextTokens = await this.deps.contextWindow(agent, model, signal);
    if (signal.aborted) throw new Error('Cancelled before the agent started.');
    if (contextTokens === undefined)
      throw new Error(
        `Coding route refused: the context window of ${agent}${model ? ' ' + model : ''} is not known; set it in ` +
          `config.json codingContextWindows.${agent}["${model ?? 'default'}"].`,
      );
    return { contextTokens };
  }

  private runningOn(jobId: string): boolean {
    return [...this.recent.values()].some((r) => r.summary.worktreeJob === jobId && r.summary.state === 'running');
  }

  private launch(input: JobLaunch, sortieId: string): void {
    const { jobId, runId, resumes } = input;
    // The queue's row, whose ID names the job's branch, stays the same when the job goes on (B-614).
    const queueRow = resumes ? jobId : runId;
    const repo = this.deps.allowlist().find((r) => r.id === input.repoId)!;
    this.jobs.begin(
      {
        id: `coding-${runId}`,
        sortieId,
        key: `coding:${repo.id}`,
        hash: input.agent + ':' + (input.model ?? ''),
      },
      new Date(),
      () => {
        // A restart in the place its run just gave up was compared with every job that began meanwhile.
        if (input.goesOnInPlace) return null;
        const wait = this.neighbours.wait(repo.id, { job: jobId, step: input.stepId ?? null }, false);
        if (!wait) return null;
        // With one job at a time the receipt's own words name the job that holds the repository.
        return 'limit' in wait && wait.limit === 1 ? undefined : `Not started: ${jobWaitText(wait, 'en')}.`;
      },
    );
    const leased = input.agent === 'opencode' && input.model;
    if (leased)
      this.deps.db
        .prepare('INSERT INTO coding_model_leases(job_id, model, started) VALUES(?, ?, ?)')
        .run(runId, input.model!, new Date().toISOString());
    const freeLease = () => {
      if (leased) this.deps.db.prepare('DELETE FROM coding_model_leases WHERE job_id = ?').run(runId);
    };
    const output = new JobOutput();
    const events = new JobEvents();
    const parser = new JobEventParser(undefined, (event, id) => events.add(event, id));
    const actor = codingJobActor({
      agent: input.agent,
      model: input.model ?? null,
      jobId: runId,
      ...(input.onBehalfOf ? { onBehalfOf: input.onBehalfOf } : {}),
    });
    const actedBy = `Acted by: ${actorLine(actor)}.`;
    const title = input.stepId ? stepTitle(repo.localPath, input.stepId) : undefined;
    const summary: CodingJobSummary = {
      jobId: runId,
      worktreeJob: jobId,
      repoId: repo.id,
      agent: input.agent,
      model: input.model ?? null,
      ...(input.agent === 'claude-sdk' ? { billing: 'api-credit' as const } : {}),
      stepId: input.stepId ?? null,
      ...(title ? { title } : {}),
      started: new Date().toISOString(),
      state: 'running',
      actor,
    };
    this.recent.set(runId, { summary, output, events });
    for (const old of [...this.recent.keys()].slice(0, Math.max(0, this.recent.size - KEEP_RECENT)))
      this.recent.delete(old);
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    if (input.goesOnFrom) this.goesOnFrom.set(runId, input.goesOnFrom);
    const queue = /^queue (\d+)$/.exec(input.onBehalfOf ?? '')?.[1];
    const record = this.keepRun(input, sortieId, title, summary, output, events, queue);
    const ended = (state: CodingJobSummary['state']) => {
      summary.state = state;
      summary.ended = new Date().toISOString();
      output.end();
      parser.finish();
      this.controllers.delete(runId);
      this.goesOnFrom.delete(runId);
    };
    let reported = false;
    const end = (outcome: { result?: CodingJobResult; error?: string }) => {
      reported = true;
      return this.deps.onEnded?.({
        runId,
        repoId: repo.id,
        stepId: input.stepId ?? null,
        ...(input.laneId ? { laneId: input.laneId } : {}),
        ...(input.startRef ? { startRef: input.startRef } : {}),
        ...outcome,
      });
    };
    // B-450: what the job came to, as data beside its inbox line (Telegram shows it by outcome).
    const notice = (outcome: CodingJobOutcome, text: string, prUrl?: string): CodingJobNotice => {
      return {
        outcome,
        jobId: runId,
        repoId: repo.id,
        ...(input.stepId ? { stepId: input.stepId } : {}),
        ...(title ? { title } : {}),
        ...(queue !== undefined ? { queue: Number(queue) } : {}),
        ...(input.laneId ? { lane: input.laneId } : {}),
        ...(input.byOwner ? { byOwner: true } : {}),
        durationMs: Date.now() - Date.parse(summary.started),
        summary: text,
        ...(prUrl ? { prUrl } : {}),
      };
    };
    // F-166-T27: the job's token counts go to the private work-usage store, once, whichever way the job ends. A store
    // failure is caught inside (one line, no contents) and never changes the job.
    const ledger: Promise<UsageJob | undefined> =
      this.deps.usageStore && (input.agent === 'claude' || input.agent === 'codex')
        ? beginUsage(this.deps.usageStore(), {
            runId,
            repository: repo.id,
            stepId: input.stepId,
            agent: input.agent,
            model: input.model,
            activity: 'coding',
          })
        : Promise.resolve(undefined);
    const closeUsage = async (usage: readonly AgentUsage[] | undefined, outcome: UsageOutcome) =>
      finishUsage(await ledger, usage, outcome);
    let runner: CodingJobAgentRunner;
    try {
      runner = this.deps.runnerFor(input.agent, input.model, {
        ...(queue === undefined ? {} : { queue: Number(queue) }),
        ...(queue !== undefined && input.stepId ? { step: `${repo.id}:${input.stepId}` } : {}),
        ...(input.laneId ? { laneId: input.laneId } : {}),
        ...(resumes ? { resume: resumes.sessionId } : {}),
        ...(input.spentUsd === undefined ? {} : { spentUsd: input.spentUsd }),
      });
      if (!resumes) this.takeOver(jobId, 'the job was run again before its limit reset');
    } catch (e) {
      // B-410: a launch that throws after jobs.begin ends its EVA row, its lease and its summary; the caller sees the throw.
      freeLease();
      ended('failed');
      void closeUsage(undefined, 'failed');
      record({ state: 'failed', result: 'failed', detail: e instanceof Error ? e.message : String(e) });
      this.jobs.finish(`coding-${runId}`, 'failed', `${e instanceof Error ? e.message : String(e)} ${actedBy}`);
      throw e;
    }
    const options = {
      onOutput: (chunk: string) => output.append(chunk),
      onMessage: (message: unknown) => {
        parser.feedMessage(message);
        if (parser.tokens) summary.tokensSoFar = parser.tokens;
      },
      signal: controller.signal,
      ...(input.startRef ? { startRef: input.startRef } : {}),
      ...(this.deps.dataDir ? { dataDir: this.deps.dataDir } : {}),
    };
    const run = this.routeFor(input.agent, input.model, controller.signal)
      .then(async (route) => {
        if (resumes) await this.unchanged(repo.id, jobId, resumes);
        const routed = { ...options, ...(route ? { route } : {}) };
        return input.stepped
          ? runCodingJobSteps(this.plans, jobId, this.deps.allowlist(), runner, routed)
          : runCodingJobInWorktree(
              { repoId: repo.id, jobId, prompt: input.prompt, ...(input.stepId ? { stepId: input.stepId } : {}) },
              this.deps.allowlist(),
              runner,
              routed,
            );
      })
      .then(
        async (res) => {
          freeLease();
          if (!res.spend.tokensUnknown || res.spend.costUsd)
            summary.spend = { tokens: res.spend.tokens, costUsd: res.spend.costUsd };
          // A limit hand-off and a stop end the ledger job `interrupted`; a refused start, a failure `failed`.
          await closeUsage(
            res.spend.usage,
            res.limit || res.status === 'cancelled' ? 'interrupted' : res.status === 'completed' ? 'done' : 'failed',
          );
          // F-228: a job that asked for a package: the gate, then the install, while the repository lock is held.
          const asked =
            res.status === 'completed' && !res.limit ? parsePackageRequest(res.testResult.summary) : undefined;
          const pkg = asked && 'error' in asked ? undefined : asked;
          const installed = pkg ? await this.packageFor(input, res, pkg, controller.signal) : undefined;
          // B-383: a run with no result says what it counted and that its reservation stays; nerv eva jobs and the job
          // view (the end of its output) both show it, with where the work is.
          const unsettled = res.spend.unsettledUsd;
          const detail =
            unsettled === undefined
              ? res.testResult.summary
              : `${res.testResult.summary} API credit: $${res.spend.costUsd.toFixed(2)} counted by the proxy; the ` +
                `$${unsettled.toFixed(2)} reservation stays unsettled for the day cap (no result).`;
          const before = this.kept(() => this.history.headOf(jobId));
          const work = await jobBranchWork(repo, res.branch).catch(() => undefined);
          if (res.status !== 'completed' || unsettled !== undefined) output.append(`\n${detail} ${actedBy}\n`);
          // B-614: the run can be stopped until it is known whether the job goes on; stopped, it is no limit any more.
          let limited: string | undefined;
          try {
            limited = await this.handOff(input, sortieId, res, controller.signal);
          } finally {
            if (res.limit && !limited && controller.signal.aborted) {
              const { limit: _over, ...rest } = res;
              res = { ...rest, status: 'cancelled' };
            }
            ended(res.limit ? 'failed' : res.status);
          }
          // B-476-T01, B-551-T01: a finished job on a 'Failing test first' step whose commits do not hold the test
          // first, or hold no fix, is sent back: no PR, and a failed end the queue retries once in a fresh session.
          // B-551-T02: with no fix because the job skipped the step, it ends skipped: no PR and no retry.
          const completed = res.status === 'completed' && !res.limit && !asked && res.testResult.passed;
          const { stepId } = input;
          const lacking = completed && stepId ? this.testFirst(repo, stepId, res.branch) : null;
          const skipped = lacking?.cause === 'fix-missing' && queue !== undefined ? this.skippedStep(queueRow) : null;
          const refusal = skipped ? null : lacking;
          const skippedNote = skipped ? (skipped.note ? `skipped: ${skipped.note}` : 'skipped') : null;
          const sentBack = refusal?.reason ?? null;
          record(jobCameTo(res, skippedNote ?? detail, sentBack, work, before));
          this.jobEnded(
            queueRow,
            res.status === 'completed' && !res.limit && !sentBack ? 'ended' : 'failed',
            sentBack ?? skippedNote ?? limited ?? `${res.status}: ${res.testResult.summary}`,
            refusal ? { cause: refusal.cause } : jobEnd(input.agent, res, limited),
            input.agent,
          );
          if (limited) {
            this.jobs.finish(`coding-${runId}`, 'failed', `usage limit. ${actedBy}`);
            this.deps.notify(
              limited,
              actor,
              notice(limited.startsWith(NEEDS_ATTENTION) ? 'waiting' : 'stopped', limited),
            );
            end({ result: res });
            return res;
          }
          // B-464: a design document the job wrote gets an owner-check step on its branch, before its PR is proposed.
          // B-564-T02: while the job still holds the repository, because a queue's start can come in between.
          if (completed && !sentBack && !skipped && stepId) await this.ownerCheck(repo, res, stepId);
          this.jobs.finish(
            `coding-${runId}`,
            !sentBack && (res.status === 'completed' || res.status === 'cancelled' || res.status === 'not_started')
              ? res.status
              : 'failed',
            `${sentBack ?? skippedNote ?? detail} ${actedBy}`,
          );
          if (sentBack) {
            const line = `Coding job ${runId} (${repo.id}) sent back, no PR: ${sentBack}`;
            this.deps.notify(line, actor, notice('failed', sentBack));
            end({ result: res });
            return res;
          }
          if (asked && 'error' in asked) {
            const line = `Coding job ${runId} (${repo.id}) made a package request NERV cannot read: ${asked.error}.`;
            this.deps.notify(line, undefined, notice('failed', line));
            end({ result: res });
            return res;
          }
          if (pkg && installed) {
            const id = `${pkg.name}@${pkg.version}`;
            if (!installed.ok && installed.owner && this.askOwner(input, res, pkg, sortieId, notice)) {
              // F-228-T05: the owner's card decides; nothing installs and nothing restarts until the tap.
              const line = `Coding job ${runId} (${repo.id}) asks for ${id} (${pkg.why}): ${installed.why}. Your approval card is waiting; nothing is installed until you approve it.`;
              this.deps.notify(line, undefined, notice('waiting', line), 'debug');
              end({ result: res });
              return res;
            }
            if (!installed.ok) {
              const line = installed.owner
                ? `Coding job ${runId} (${repo.id}) asks for ${id} (${pkg.why}): it needs your approval: ${installed.why}.`
                : `Coding job ${runId} (${repo.id}) asked for ${id} (${pkg.why}); the install stopped: ${installed.why}.`;
              this.deps.notify(line, undefined, notice(installed.owner ? 'waiting' : 'failed', line));
              end({ result: res });
              return res;
            }
            // B-614: stopped after the install and before the run was over.
            if (controller.signal.aborted) {
              const line = `Coding job ${runId} (${repo.id}): ${id} is installed on ${res.branch}, and the job was stopped: it does not start again.`;
              this.deps.notify(line, undefined, notice('stopped', line));
              end({ result: res });
              return res;
            }
            let restartId: string;
            try {
              restartId = this.restartAfterInstall(input, res, pkg, installed.commit, sortieId, true);
            } catch (e) {
              const line = `Coding job ${runId} (${repo.id}): ${id} is installed on ${res.branch}, but the job could not restart: ${e instanceof Error ? e.message : String(e)}`;
              this.deps.notify(line, undefined, notice('failed', line));
              end({ result: res });
              return res;
            }
            // B-410-T01: the restarted job now owns the lane's end, so a throw below reports no second one.
            reported = true;
            const line = `Coding job ${runId} (${repo.id}) asked for ${id} (${pkg.why}): pre-approved, installed on ${res.branch} and restarted as ${restartId}.`;
            this.deps.notify(line, undefined, notice('started', line));
            // F-223-T03 with F-228: the restarted job carries the lane on; its own end is the one the lane counts.
            return res;
          }
          // B-387: a refused job never ran; it does not read as a completed one.
          if (res.status === 'not_started')
            this.deps.notify(
              `Coding job ${runId} (${repo.id}, ${input.agent}) did not start. ${res.testResult.summary}`,
              actor,
              notice('skipped', res.testResult.summary),
            );
          else if (skipped)
            this.deps.notify(
              `Coding job ${runId} (${repo.id}) skipped, no PR${skipped.note ? `: ${skipped.note}` : ''}`,
              actor,
              notice('skipped', skipped.note || res.testResult.summary),
            );
          else {
            const upTo = wentOn(runId) ? 'up to ' : '';
            const tokensText =
              res.reachedLimit && !res.spend.tokens
                ? 'tokens not measured'
                : res.spend.tokensUnknown && !res.spend.tokens
                  ? 'tokens unknown'
                  : `${upTo}${res.spend.tokens} tokens`;
            const line =
              `Coding job ${runId} (${repo.id}, ${input.agent}${input.model ? ' ' + input.model : ''}${input.agent === 'claude-sdk' ? ', API credit' : ''}${input.laneId ? `, lane ${input.laneId}` : ''}) ${res.status}: ` +
              `${res.testResult.passed ? 'agent reports success' : 'agent reports a problem'}; branch ${res.branch}; ` +
              `${tokensText}${res.spend.costUsd ? `, ${upTo}$${res.spend.costUsd.toFixed(2)}` : ''}. ${res.testResult.summary.slice(0, 300)}${this.afterLimit(input, res)}`;
            const done = res.status === 'completed' && res.testResult.passed;
            // A finished job's line waits for its PR: the card that waits, or the PR a queue grant opened.
            const jobLine: CodingJobLine = { message: line, actor, notice: notice('done', res.testResult.summary) };
            if (!done || !this.proposePr(repo, jobId, input.stepId, res, actedBy, jobLine))
              this.deps.notify(
                line,
                actor,
                notice(done ? 'done' : res.status === 'cancelled' ? 'stopped' : 'failed', res.testResult.summary),
              );
          }
          end({ result: res });
          return res;
        },
        async (err: unknown) => {
          freeLease();
          ended('failed');
          await closeUsage(undefined, 'failed');
          const why = err instanceof Error ? err.message : String(err);
          record({ state: 'failed', result: 'failed', detail: why });
          this.jobEnded(
            queueRow,
            'failed',
            why,
            { cause: err instanceof NotResumedError ? 'not-resumed' : classifyRunFailure(input.agent, why).cause },
            input.agent,
          );
          this.jobs.finish(`coding-${runId}`, 'failed', `${why} ${actedBy}`);
          this.deps.notify(
            err instanceof NotResumedError
              ? `${NEEDS_ATTENTION}: coding job ${jobId} did not go on after its usage limit: ${why}. Nothing was run; its work is on its branch and in its folder.`
              : `Coding job ${runId} (${repo.id}, ${input.agent}) could not run: ${why.slice(0, 300)}`,
            actor,
            notice('failed', why),
          );
          end({ error: why });
          return undefined;
        },
      )
      .catch((err: unknown) => {
        // B-410-T01: a throw in the success handler (handOff, notify, proposePr) still reports the job's end to its lane.
        const why = err instanceof Error ? err.message : String(err);
        console.error(`Coding job ${runId}: its end handling threw: ${why}`);
        record({ state: 'failed', result: 'failed', detail: why });
        if (!reported) end({ error: why });
        return undefined;
      });
    this.runs.set(runId, run);
  }

  /**
   * F-228-T03, T04: the gate for the requested package, then the install outside the sandbox. The gate sees only the
   * package, the owner's other repositories and his allowlist: no lane or job approval covers an unknown package.
   */
  private async packageFor(
    input: JobLaunch,
    res: CodingJobResult,
    pkg: PackageRequest,
    signal: AbortSignal,
    ownerApproved = false,
  ): Promise<InstallOutcome> {
    const id = `${pkg.name}@${pkg.version}`;
    const no = this.noRestart(input, res);
    if (no)
      return { ok: false, why: `${no}, so the job cannot start again with it; ask for changes on its page to go on` };
    try {
      const repos = this.deps.allowlist();
      const repo = repos.find((r) => r.id === input.repoId)!;
      const known = readKnownPackages(repos, repo.id);
      const allow = this.deps.packageAllowlist?.() ?? [];
      // F-228-T05: the owner's tap covers exactly this package at this version; a refusal of the gate stands, and any
      // other unknown package in the lockfile still needs its own approval.
      const gate = (p: { name: string; version: string; integrity?: string }): GateVerdict => {
        const verdict = gatePackage(p, known, allow);
        return ownerApproved && verdict.decision === 'owner' && p.name === pkg.name && p.version === pkg.version
          ? { decision: 'pre-approved', why: `${id} was approved by the owner` }
          : verdict;
      };
      const first = gate(pkg);
      if (first.decision !== 'pre-approved') return { ok: false, why: first.why, owner: [id] };
      const restarts = this.packageRestarts.get(input.jobId) ?? 0;
      if (restarts >= MAX_PACKAGE_RESTARTS)
        return { ok: false, why: `the job was already restarted ${restarts} times for packages` };
      const out = await (this.deps.installPackage ?? installApprovedPackage)({
        repoPath: repo.localPath,
        worktreePath: res.worktreePath,
        branch: res.branch,
        baseBranch: repo.defaultBranch,
        request: pkg,
        gate,
        signal,
      });
      if (signal.aborted) return { ok: false, why: 'the job was stopped during the install' };
      if (out.ok) this.packageRestarts.set(input.jobId, restarts + 1);
      return out;
    } catch (e) {
      return { ok: false, why: e instanceof Error ? e.message : String(e) };
    }
  }

  /** B-614: why a job that went on after its usage limit starts no further run; undefined for any other job. */
  private noRestart(input: JobLaunch, res: CodingJobResult): string | undefined {
    if (input.spentUsd === undefined) return undefined;
    if (input.basePrompt === undefined) return 'NERV did not keep what it was told';
    if (res.spend.costUnknown) return COST_UNKNOWN;
    return this.left(input.spentUsd + res.spend.costUsd) < MIN_LEFT_USD ? LIMIT_USED_UP : undefined;
  }

  /**
   * The job restarts on the branch NERV installed the package on, with a prompt that says so. B-614: one that went on
   * after its usage limit has what all its runs left of its spending limit; a resumed session may count its first run's
   * cost again, so what is left is never too much.
   */
  private restartAfterInstall(
    input: JobLaunch,
    res: CodingJobResult,
    pkg: PackageRequest,
    commit: string,
    sortieId: string,
    goesOnInPlace = false,
  ): string {
    const basePrompt = input.basePrompt ?? input.prompt;
    const restartId = `${input.jobId}-p${randomUUID().slice(0, 4)}`;
    const { resumes: _over, ...rest } = input;
    this.launch(
      {
        ...rest,
        ...(input.spentUsd === undefined ? {} : { spentUsd: input.spentUsd + res.spend.costUsd }),
        goesOnFrom: [...(input.goesOnFrom ?? []), input.runId],
        basePrompt,
        prompt:
          `${basePrompt}\n\nNERV installed ${pkg.name}@${pkg.version} for this step: commit ${commit.slice(0, 12)} on ` +
          'this branch changes package.json and package-lock.json. Run npm ci --offline --ignore-scripts, then continue the step.',
        runId: restartId,
        goesOnInPlace,
        // F-223-T03: a lane counts the job's own commits from here, not NERV's install commit.
        ...(input.startRef ? { startRef: commit } : {}),
      },
      sortieId,
    );
    return restartId;
  }

  /**
   * F-228-T05: an unknown package becomes the owner's card (name, exact version, why, repository, job). The request is
   * kept in memory with the finished run; a card that is never answered installs nothing, and one answered after a
   * service restart finds nothing waiting. False when no card could be made: the owner is told in the inbox only.
   */
  private askOwner(
    input: JobLaunch,
    res: CodingJobResult,
    pkg: PackageRequest,
    sortieId: string,
    tell: (outcome: CodingJobOutcome, text: string) => CodingJobNotice,
  ): boolean {
    if (!this.deps.requestPackageApproval) return false;
    try {
      this.deps.requestPackageApproval({
        runId: input.runId,
        jobId: input.jobId,
        repoId: input.repoId,
        branch: res.branch,
        name: pkg.name,
        version: pkg.version,
        dev: pkg.dev,
        why: pkg.why,
      });
    } catch (e) {
      console.error(`Coding job ${input.runId}: the package card was not made: ${e instanceof Error ? e.message : e}`);
      return false;
    }
    this.waitingPackages.set(input.runId, { input, res, pkg, sortieId, tell });
    return true;
  }

  /** F-228-T05: the owner approved the card: the install and the restart run now, for exactly that package. */
  async approvePackage(
    card: { runId: string; name: string; version: string },
    sortieId: string,
  ): Promise<{ jobId: string; package: string; restartId: string }> {
    const waiting = this.waitingPackages.get(card.runId);
    if (!waiting || waiting.pkg.name !== card.name || waiting.pkg.version !== card.version)
      throw new Error(`Nothing is waiting for ${card.name}@${card.version} from job ${card.runId}: ask the job again.`);
    this.waitingPackages.delete(card.runId);
    const { input, res, pkg } = waiting;
    const id = `${pkg.name}@${pkg.version}`;
    const installed = await this.packageFor(input, res, pkg, new AbortController().signal, true);
    if (!installed.ok) {
      const line = `Coding job ${input.runId} (${input.repoId}): you approved ${id}, but the install stopped: ${installed.why}.`;
      this.deps.notify(line, undefined, waiting.tell('failed', line));
      throw new Error(installed.why);
    }
    const restartId = this.restartAfterInstall(input, res, pkg, installed.commit, sortieId);
    const line = `Coding job ${input.runId} (${input.repoId}) asked for ${id} (${pkg.why}): you approved it; installed on ${res.branch} and restarted as ${restartId}.`;
    this.deps.notify(line, undefined, waiting.tell('started', line));
    return { jobId: input.jobId, package: id, restartId };
  }

  /** F-228-T05: the owner refused the card: the request ends, nothing is installed, and the job's line says so. */
  refusePackage(card: { runId: string; name: string; version: string }): void {
    const waiting = this.waitingPackages.get(card.runId);
    this.waitingPackages.delete(card.runId);
    const line = `Coding job ${card.runId}: you refused ${card.name}@${card.version}. Nothing was installed and the request ended; the job does not restart (its branch keeps its work).`;
    // The run has ended, so the job is told on its own line (its notice), which the inbox also shows the owner.
    this.deps.notify(line, undefined, waiting?.tell('stopped', line));
  }

  /** B-551-T02: the skip note when this queue job skipped its step, else null. */
  private skippedStep(jobId: string): { note: string | null } | null {
    const has = (name: string) =>
      !!this.deps.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    if (!has('queue_jobs') || !has('queue_steps')) return null;
    const row = this.deps.db
      .prepare(
        "SELECT s.note FROM queue_jobs j JOIN queue_steps s ON s.queue = j.queue AND s.batch = j.batch AND s.step = j.step WHERE j.job_id = ? AND j.state = 'running' AND s.state = 'skipped'",
      )
      .get(jobId) as { note: string | null } | undefined;
    return row ?? null;
  }

  /** B-476-T01, B-551-T01: why the job's branch is no 'Failing test first' step's work; null for any other step. */
  private testFirst(repo: AllowedCodingRepo, stepId: string, branch: string): ReturnType<typeof testFirstRefusal> {
    if (!/^Failing test first\b/i.test(stepTitle(repo.localPath, stepId) ?? '')) return null;
    try {
      return testFirstRefusal(repo, branch, isTestOnlyStep(stepResources(repo.localPath, stepId)));
    } catch {
      // The branch cannot be read: proposePr says so on its own line, as before.
      return null;
    }
  }

  /** F-185-T04: a failing listener never changes the job's own outcome. */
  private jobEnded(runId: string, state: 'ended' | 'failed', reason: string, end: JobEnd, agent: string): void {
    try {
      this.deps.onJobEnd?.(runId, state, reason, end, agent);
    } catch (e) {
      console.error(`Coding job ${runId}: its end was not recorded: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * F-224: a job that completed, whose agent reports success, with commits of its own proposes its Open PR card. A failed,
   * cancelled or limited run proposes none, and neither does a branch whose newest commit is NERV's WIP commit of a
   * stopped run (B-383): the owner opens that one from the job view if they want it.
   */
  private proposePr(
    repo: AllowedCodingRepo,
    jobId: string,
    stepId: string | undefined,
    res: CodingJobResult,
    actedBy: string,
    line: CodingJobLine,
  ): boolean {
    if (!this.deps.proposePr || res.status !== 'completed' || res.limit || !res.testResult.passed) return false;
    try {
      const branch = jobBranchCommits(repo, res.branch);
      if (branch.count < 1 || branch.tip.startsWith('WIP:')) return false;
      this.deps.proposePr({
        jobId,
        args: {
          worktreePath: res.worktreePath,
          branch: res.branch,
          baseBranch: repo.defaultBranch,
          title: `${stepId ?? jobId}: coding job ${jobId}`,
          body: actedBy,
          diffSummary: branch.stat.slice(0, 4000) || `${branch.count} commit(s)`,
          head: branch.head,
        },
        line,
      });
      return true;
    } catch (e) {
      this.deps.notify(
        ...settledLine(line, 'failed', {
          error: `Its Open PR card could not be proposed (${e instanceof Error ? e.message.slice(0, 200) : String(e)}); open it from the job view.`,
        }),
      );
      return true;
    }
  }

  /** B-464: a failure to add the owner-check step is told in the inbox; it never changes the job's own outcome. */
  private async ownerCheck(repo: AllowedCodingRepo, res: CodingJobResult, stepId: string): Promise<void> {
    try {
      await leaveOwnerCheck(repo, res, stepId);
    } catch (e) {
      this.deps.notify(
        `Coding job ${stepId} (${repo.id}) wrote a design document but its owner-check step was not added: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`,
        undefined,
        undefined,
        'info',
      );
    }
  }

  /** F-185-T34: an allowlisted repository's checkout path (a queue grant's push is bound to its job's worktree there). */
  repoPath(repoId: string): string | undefined {
    return this.deps.allowlist().find((r) => r.id === repoId)?.localPath;
  }

  /** F-090-T10: the newest jobs, newest first; F-216-T06: those of before this start too, with what is kept of each. */
  list(): CodingJobSummary[] {
    const kept = new Map((this.kept(() => this.history.newest(KEEP_RECENT)) ?? []).map((r) => [r.jobId, r]));
    const own = [...this.recent.entries()].map(([id, r]) => ({ ...kept.get(id), ...r.summary })).reverse();
    return [...own, ...[...kept.values()].filter((r) => !this.recent.has(r.jobId))]
      .slice(0, KEEP_RECENT)
      .map((r) => this.marked(r));
  }

  private olderNamed = false;
  /** F-216-T09: once a start, the runs from before the history get their steps' titles from the repositories. */
  nameOlder(): void {
    if (this.olderNamed) return;
    this.olderNamed = true;
    const repos = new Map(this.deps.allowlist().map((r) => [r.id, r.localPath]));
    this.kept(() =>
      this.history.nameOlder((repoId, stepId) => {
        const path = repos.get(repoId);
        return path === undefined ? undefined : stepTitle(path, stepId);
      }),
    );
  }

  /** F-216-T11: whether the job's own folder is still there: old ones are cleaned up. */
  private hasFolder(job: { repoId: string; worktreeJob: string }): boolean {
    const path = this.repoPath(job.repoId);
    return path !== undefined && existsSync(codingJobWorktree(path, job.worktreeJob));
  }

  /** A run, marked when its folder is gone, so it cannot be asked for changes (F-216-T11), or when it goes on (B-614). */
  marked<T extends CodingJobSummary>(run: T): T {
    if (run.state === 'running') return run;
    const waiting = this.deps.sessionLimits?.waiting(run.jobId);
    return {
      ...run,
      ...(this.hasFolder(run) ? {} : { noFolder: true as const }),
      ...(waiting?.runId === run.jobId ? { goesOn: waiting.resetAt } : {}),
    };
  }

  /** F-216-T11: the projects where a job can start. */
  projects(): string[] {
    return this.deps.allowlist().map((r) => r.id);
  }

  /** F-216-T11: why this agent starts no job now (the day's API-credit limit is reached, say), asked before a start. */
  refusal(ask: { agent?: unknown; model?: unknown; jobId?: unknown }): string | undefined {
    const job = typeof ask.jobId === 'string' ? this.history.firstOf(ask.jobId) : ask;
    if (!job || !isCodingAgent(String(job.agent))) return undefined;
    const model = typeof job.model === 'string' ? job.model : undefined;
    return this.deps.runnerFor(job.agent as CodingJobAgent, model).refusal?.();
  }

  /** F-216-T11: what a failed or stopped run's job was started with, for the owner's Try again. */
  startedWith(runId: string): CodingJobRetry | undefined {
    const run = this.history.page({ run: runId }).runs[0];
    return run && this.withRetry(run).retry;
  }

  /** F-216-T11: with what a failed or stopped run's job was started, to start it once more; its steps too. */
  withRetry(run: CodingRun): CodingRun {
    if (run.result !== 'failed' && run.result !== 'stopped') return run;
    const first = this.history.firstOf(run.worktreeJob);
    if (!first?.prompt) return run;
    const steps = this.plans.steps(run.worktreeJob).map((s) => s.instruction);
    const retry: CodingJobRetry = {
      repoId: first.repoId,
      agent: first.agent,
      ...(first.model ? { model: first.model } : {}),
      ...(first.stepId ? { stepId: first.stepId } : {}),
      prompt: first.prompt,
      ...(steps.length ? { steps } : {}),
    };
    return Buffer.byteLength(JSON.stringify(retry)) <= RETRY_BYTES ? { ...run, retry } : run;
  }

  /** F-216-T06: a history that cannot be read or written is said in the log and never changes a job. */
  private kept<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (e) {
      console.error(`Coding job history: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  /** F-216-T06, T08: keeps a run's row, and its actions and output as they come; gives what writes its end, once. */
  private keepRun(
    input: CodingJobStart,
    sortieId: string,
    title: string | undefined,
    summary: CodingJobSummary,
    output: JobOutput,
    events: JobEvents,
    queue: string | undefined,
  ): (end: CodingRunEnd) => void {
    this.kept(() =>
      this.history.begin(summary, {
        ...(title ? { title } : {}),
        ...(queue === undefined ? {} : { queue: Number(queue) }),
        ...(input.laneId ? { lane: input.laneId } : {}),
        ...(this.deps.hidesIn?.(sortieId, input.prompt) ? {} : { prompt: input.prompt }),
      }),
    );
    const log = this.history.log(summary.jobId, events, () => output.read(0));
    let flushing = true;
    const flush = () => {
      // After one failure (a closed database) nothing more is tried until the end.
      if (flushing) flushing = this.kept(() => (log.flush(), true)) ?? false;
    };
    const timer = setInterval(flush, WRITE_EVERY_MS);
    timer.unref();
    let ended = false;
    return (end) => {
      if (ended) return;
      ended = true;
      clearInterval(timer);
      this.kept(() => log.flush());
      const tests = events
        .read()
        .events.map((e) => e.result)
        .findLast((r) => r?.testsPassed !== undefined || r?.testsFailed !== undefined);
      // The end the live list shows.
      const at = summary.ended ? new Date(summary.ended) : new Date();
      this.kept(() => this.history.end(summary.jobId, { ...end, ...(tests ? { tests } : {}) }, at));
    };
  }

  /** F-090-T10: a job's redacted output after an offset, a part at a time; undefined for a job this service does not know. */
  output(jobId: string, after: number): OutputRead | undefined {
    const read = this.recent.get(jobId)?.output.read(after);
    return read ? outputPart(read) : this.history.output(jobId, after);
  }

  /** Resolves when the job has ended (tests and the CLI wait on it). */
  settled(jobId: string): Promise<CodingJobResult | undefined> | undefined {
    return this.runs.get(jobId);
  }
}
