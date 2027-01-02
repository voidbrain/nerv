/**
 * F-239-T02: reads what the rules for a coding job beside others compare (src/job-rules.ts): the jobs that run in the
 * repository, their steps' areas, and the files they and the new job change or are expected to. Plain TypeScript.
 */
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Switches } from './config-switches.ts';
import { promisify } from 'node:util';
import {
  branchStep,
  jobBranchCommits,
  jobChangedFiles,
  repositoryGitEnvAsync,
  type AllowedCodingRepo,
} from './coding-job.ts';
import { SUBMODULES_TOO } from './coding-job-git-env.ts';
import { codingJobWorktree } from './coding-job-view.ts';
import type { Strays } from './job-pr.ts';
import { repairWait } from './at-work.ts';
import { lockHolders } from './eva-jobs.ts';
import { placesForJobs } from './places.ts';
import {
  ADD_ONLY_FILES,
  beyond,
  jobWait,
  jobWaitText,
  namesFiles,
  recordOf,
  relation,
  strayFiles,
  strayHeldBy,
  type JobWait,
} from './job-rules.ts';
import { stepFile } from './step-file.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';

/** What `neighboursOf` is made from: the jobs' own dependencies (src/coding-job-runner.ts). */
export interface NeighbourDeps {
  db: DatabaseSync;
  allowlist: () => readonly AllowedCodingRepo[];
  /** F-239-T02: how many jobs may run in one repository at once (absent: 1), and the files two may both change. */
  jobsPerRepo?: () => number;
  addOnlyFiles?: () => readonly string[];
  /** Whether the repository waits for the owner's answer about its Git settings (src/git-settings.ts). */
  gitSettings?: (repo: string) => boolean;
  /** The limits of a day of repairs (config.json). */
  limits?: () => Switches;
  /** GitHub, asked which files a step's earlier PRs changed; tests pass a stand-in. */
  neighbourGh?: GhRun;
}
export const neighboursOf = (deps: NeighbourDeps): JobNeighbours =>
  new JobNeighbours({
    db: deps.db,
    repo: (id) => deps.allowlist().find((r) => r.id === id),
    limit: () => deps.jobsPerRepo?.() ?? 1,
    addOnlyFiles: () => deps.addOnlyFiles?.() ?? ADD_ONLY_FILES,
    areas: (repo, step) => {
      const { areas } = (stepFile(repo.localPath, step) ?? {}) as { areas?: unknown };
      return Array.isArray(areas) ? areas.filter((a) => typeof a === 'string') : [];
    },
    ...(deps.limits ? { limits: deps.limits } : {}),
    ...(deps.gitSettings ? { asks: deps.gitSettings } : {}),
    ...(deps.neighbourGh ? { gh: deps.neighbourGh } : {}),
  });

/** A PR with more files than this is a train or a sweep: it says nothing about one step's files. */
const MAX_PR_FILES = 100;
/** PRs asked of GitHub in one call. */
const PRS_A_CALL = 25;
/** A start waits this long for the files at most, under the 5 s of the call that asks; the reading goes on behind it. */
const READ_WAIT_MS = 2500;
/** What was read of the running jobs' files is too old for a start after this long. */
const FRESH_MS = 5 * 60_000;

/**
 * The name of a later run of a job: l goes on after a usage limit, c was asked for changes, r and p start again. Its four
 * characters repeat once in 65,536 draws (seen in CI on 2026-12-31), and EVA refuses a run it has a receipt of.
 */
export function nextRunId(
  jobs: { receipt(id: string): unknown },
  jobId: string,
  kind: 'l' | 'c' | 'r' | 'p',
  draw: () => string = randomUUID,
): string {
  let runId: string;
  do runId = `${jobId}-${kind}${draw().slice(0, 4)}`;
  while (jobs.receipt(`coding-${runId}`));
  return runId;
}

/** The job of an EVA receipt (`coding-<run>`), whose run may be a later one of the job (a change asked, a resume). */
export function receiptJob(id: string): { job: string; step: string | null } {
  const run = id.replace(/^coding-/, '');
  const job = /^(.*-[0-9a-f]{8})-[clpr][0-9a-f]{4}$/.exec(run)?.[1] ?? run;
  return { job, step: branchStep(`coding/${job}`) ?? null };
}

/** The jobs that hold a place in `repo`: running, or interrupted and not reconciled. */
export function repoJobs(db: DatabaseSync, repo: string): { id: string; job: string; step: string | null }[] {
  return lockHolders(db, `coding:${repo}`).map((r) => ({ id: r.id, ...receiptJob(r.id) }));
}

interface Prepared {
  at: number;
  areas: readonly string[];
  /** The step's expected files; absent when it waits for another reason, or they could not be read. */
  files?: readonly string[];
  named: boolean;
  /** By receipt: what each running job is on. */
  others: Map<string, { areas: readonly string[]; named: boolean; files?: readonly string[] | 'many' }>;
}

const run = promisify(execFile);

/** Reads the areas and files that `jobWait` compares: from the default branch, GitHub and the running jobs' worktrees. */
export class JobNeighbours {
  private readonly prepared = new Map<string, Prepared>();
  private readonly reading = new Map<string, Promise<void>>();
  /** A merged PR's files never change; one that is not merged is not kept. */
  private readonly prFiles = new Map<string, readonly string[]>();
  private readonly deps: {
    db: DatabaseSync;
    repo: (id: string) => AllowedCodingRepo | undefined;
    limit: () => number;
    addOnlyFiles: () => readonly string[];
    /** Whether the repository waits for the owner's answer about its Git settings (src/git-settings.ts). */
    asks?: (repo: string) => boolean;
    /** The limits of a day of repairs (config.json). */
    limits?: () => Switches;
    /** A step's areas in the repository's own checkout, for a start nobody prepared. */
    areas: (repo: AllowedCodingRepo, step: string) => readonly string[];
    gh?: GhRun;
    waitMs?: number;
  };
  constructor(deps: JobNeighbours['deps']) {
    this.deps = deps;
  }

  /**
   * Reads what a start of `step` is compared with, when a job runs beside it; before a queue's or a lane's start. Returns
   * after `READ_WAIT_MS` at most: until it is read, `wait` with `strict` lets nothing start.
   */
  async prepare(repo: string, step: string): Promise<void> {
    const key = `${repo}:${step}`;
    const running = repoJobs(this.deps.db, repo);
    if (!running.length || running.length >= this.deps.limit()) return void this.prepared.delete(key);
    const reading =
      this.reading.get(key) ??
      this.read(repo, step, running)
        .catch((e: unknown) => {
          this.prepared.delete(key);
          console.error(
            `The files of ${key} were not read: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`,
          );
        })
        .finally(() => this.reading.delete(key));
    this.reading.set(key, reading);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      reading,
      new Promise<void>((done) => (timer = setTimeout(done, this.deps.waitMs ?? READ_WAIT_MS))),
    ]);
    clearTimeout(timer);
  }

  /**
   * Why a job of `step` does not start now, read in the caller's transaction. `strict`: a start that must have been
   * prepared (a queue's, a lane's); the owner's own start compares the record and the area, and files when they are known.
   */
  wait(repo: string, me: { job: string; step: string | null }, strict: boolean): JobWait | null {
    if (this.deps.asks?.(repo)) return { cause: 'git-settings', repo };
    const repair = repairWait(this.deps.db, repo, me.step, this.deps.limits?.() ?? {});
    if (repair) return repair;
    const allowed = this.deps.repo(repo);
    const known = me.step ? this.prepared.get(`${repo}:${me.step}`) : undefined;
    const ready = known && Math.abs(Date.now() - known.at) < FRESH_MS ? known : undefined;
    const areas = (step: string | null) => (step && allowed ? this.deps.areas(allowed, step) : []);
    const running = repoJobs(this.deps.db, repo).map((r) => ({
      ...r,
      areas: areas(r.step),
      ...ready?.others.get(r.id),
    }));
    const files = ready?.files ?? (strict ? [] : undefined);
    const mine = {
      ...me,
      areas: ready?.areas ?? areas(me.step),
      named: ready?.named ?? false,
      ...(files ? { files } : {}),
    };
    return jobWait(repo, mine, running, {
      limit: this.deps.limit(),
      addOnlyFiles: this.deps.addOnlyFiles(),
      all: placesForJobs(this.deps.db),
    });
  }

  /** Why the owner's own start does not begin; undefined where the receipt's own words name the job that holds the place. */
  refusal(repo: string, job: string, step: string | undefined): string | null | undefined {
    const wait = this.wait(repo, { job, step: step ?? null }, false);
    if (!wait) return null;
    return 'limit' in wait && wait.limit === 1 ? undefined : `Not started: ${jobWaitText(wait, 'en')}.`;
  }

  /**
   * F-239-T11: the files an ended job adds to its pull request that its step does not name, and the running jobs that
   * name one of them, or work on it when they name none: the pull request waits for those. What cannot be read counts
   * as a shared file: an unread job holds it, and unread files of this job are held by every job that runs beside it.
   */
  async strays(repo: string, jobId: string, step: string | undefined, prBranch?: string): Promise<Strays> {
    const allowed = this.deps.repo(repo);
    const others = repoJobs(this.deps.db, repo).filter((r) => r.job !== jobId);
    const holder = (r: (typeof others)[number], file: string | null) => ({
      ...{ job: r.job, on: r.step ? `${repo}:${r.step}` : repo, file },
    });
    const names = (of: string | null | undefined) =>
      of ? this.taskOf(allowed!, of, true).then((t) => t.resources) : Promise.resolve([]);
    const unread = (what: string) => (e: unknown) => {
      console.error(`${what} was not read: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      return null;
    };
    const [changed, mine] = allowed
      ? await Promise.all([
          this.addedBy(allowed, jobId, prBranch).catch(unread(`What ${jobId} changed`)),
          names(step).catch(unread(`What ${repo}:${step} names`)),
        ])
      : [null, null];
    if (!allowed || !changed || !mine) return { files: null, heldBy: others.map((r) => holder(r, null)) };
    const addOnly = this.deps.addOnlyFiles();
    const more = beyond(changed, mine, addOnly);
    if (!more.length) return { files: [], heldBy: [] };
    const heldBy = await Promise.all(
      others.map(async (r) => {
        const named = await names(r.step).catch(unread(`What ${repo}:${r.step} names`));
        const resources = named && (namesFiles(named, addOnly) ? named : await this.worksOn(allowed, r.job));
        if (!resources) return holder(r, null);
        const held = strayHeldBy(more, [{ on: r.job, resources }]);
        return held && holder(r, held.file);
      }),
    );
    return { files: strayFiles(changed, mine, addOnly), heldBy: heldBy.filter((h) => h !== null) };
  }

  /** The files of a job's branch that differ from the default one; for an open pull request, only those it adds to it. */
  private async addedBy(repo: AllowedCodingRepo, jobId: string, prBranch: string | undefined): Promise<string[]> {
    const { base, head } = await jobBranchCommits(repo, `coding/${jobId}`);
    const differ = async (...of: string[]) => {
      const how = [...SUBMODULES_TOO, '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'];
      return (await this.git(repo, 'diff', ...how, ...of, '--')).split('\0').filter(Boolean);
    };
    const all = await differ(`${base}...${head}`);
    if (prBranch === undefined) return all;
    const since = new Set(await differ(`refs/remotes/origin/${prBranch}`, head));
    return all.filter((f) => since.has(f));
  }

  /** What a running job that names no files changed so far; null when it cannot be read. */
  private async worksOn(repo: AllowedCodingRepo, job: string): Promise<readonly string[] | null> {
    if (!existsSync(codingJobWorktree(resolve(repo.localPath), job))) return null;
    const changed = await jobChangedFiles(repo, job).catch(() => 'many' as const);
    return changed === 'many' ? null : changed;
  }

  private async read(repo: string, step: string, running: ReturnType<typeof repoJobs>): Promise<void> {
    const allowed = this.deps.repo(repo);
    if (!allowed) return;
    const none = { areas: [] as string[], resources: [] as string[], named: false };
    const [mine, ...others] = await Promise.all([
      this.taskOf(allowed, step),
      ...running.map(async (r) => (r.step ? await this.taskOf(allowed, r.step) : none)),
    ]);
    const { areas, named } = mine;
    // A shared record or area already says no: nothing more is read, and no list of files is kept for it.
    const early = running.some(
      (r, i) => relation({ job: '', step, areas, named }, { job: r.job, step: r.step, ...others[i]! }) !== null,
    );
    const expected = async (of: string | null, task: typeof none) =>
      task.named ? task.resources : of ? this.forecast(allowed, of) : [];
    const [files, ...theirs] = early
      ? []
      : await Promise.all([
          expected(step, mine),
          ...running.map(async (r, i) => {
            const changed = await jobChangedFiles(allowed, r.job);
            return changed === 'many' ? changed : [...(await expected(r.step, others[i]!)), ...changed];
          }),
        ] as const);
    const facts: Prepared = {
      at: 0,
      areas,
      named,
      ...(files ? { files } : {}),
      others: new Map(running.map((r, i) => [r.id, { ...others[i]!, ...(theirs[i] ? { files: theirs[i] } : {}) }])),
    };
    facts.at = Date.now();
    this.prepared.set(`${repo}:${step}`, facts);
  }

  private async git(repo: AllowedCodingRepo, ...args: string[]): Promise<string> {
    const env = await repositoryGitEnvAsync(repo.localPath);
    return (await run('git', args, { cwd: repo.localPath, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 })).stdout;
  }

  /** The default branch as last fetched: the owner's checkout may stand on another branch. */
  private async ref(repo: AllowedCodingRepo): Promise<string> {
    const remote = `refs/remotes/origin/${repo.defaultBranch}`;
    return this.git(repo, 'rev-parse', '--verify', '--quiet', remote).then(
      () => remote,
      () => `refs/heads/${repo.defaultBranch}`,
    );
  }

  /** What a step says of itself on the default branch. A list with no file that is compared names none. */
  private async taskOf(
    repo: AllowedCodingRepo,
    step: string,
    /** It throws when the step's file cannot be read, instead of taking it as one that says nothing. */
    strict = false,
  ): Promise<{ areas: string[]; resources: string[]; named: boolean }> {
    const file = `${await this.ref(repo)}:docs/work/tasks/${step}.json`;
    const text = await this.git(repo, 'show', file).catch((e: unknown) => {
      if (strict) throw e;
      return '{}';
    });
    const task = JSON.parse(text) as { areas?: unknown; resources?: unknown };
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
    const resources = strings(task.resources);
    return { areas: strings(task.areas), resources, named: namesFiles(resources, this.deps.addOnlyFiles()) };
  }

  /** The files that the merged PRs of the step and of its record changed; none without such a PR. */
  private async forecast(repo: AllowedCodingRepo, step: string): Promise<string[]> {
    const tasks = `docs/work/tasks/${recordOf(step)}-T*.json`;
    const found = await this.git(repo, 'grep', '-hoE', '"pr": *[0-9]+', await this.ref(repo), '--', tasks).catch(
      (e: { code?: unknown }) => {
        if (e.code === 1) return ''; // git grep found none
        throw e;
      },
    );
    const prs = [...new Set((found.match(/\d+/g) ?? []).map(Number))];
    const files = await this.filesOf(repo.id, prs);
    return [...new Set(files.flat())];
  }

  private async filesOf(repo: string, prs: readonly number[]): Promise<(readonly string[])[]> {
    const missing = prs.filter((n) => !this.prFiles.has(`${repo}#${n}`));
    for (let i = 0; i < missing.length; i += PRS_A_CALL) {
      const asked = missing.slice(i, i + PRS_A_CALL);
      const fields = asked.map(
        (n) =>
          `p${n}: pullRequest(number: ${n}) { merged changedFiles files(first: ${MAX_PR_FILES}) { nodes { path } } }`,
      );
      const query = `query { repository(owner: "voidbrain", name: "${repo}") { ${fields.join(' ')} } }`;
      // A number that is no PR is an error beside the others' answers, which gh prints and then ends with 1.
      const text = await (this.deps.gh ?? ghLaterAs('job neighbours'))([
        'api',
        'graphql',
        '-f',
        `query=${query}`,
      ]).catch((e: { stdout?: string }) => {
        if (e.stdout?.includes('"data"')) return e.stdout;
        throw e;
      });
      const answer = JSON.parse(text) as {
        data?: {
          repository?: Record<
            string,
            { merged: boolean; changedFiles: number; files: { nodes: { path: string }[] } } | null
          > | null;
        };
      };
      const found = answer.data?.repository;
      if (!found) throw new Error(`GitHub did not answer for ${repo}`);
      for (const n of asked) {
        const pr = found[`p${n}`];
        if (pr && !pr.merged) continue;
        const says = pr && pr.changedFiles <= MAX_PR_FILES ? pr.files.nodes.map((f) => f.path) : [];
        this.prFiles.set(`${repo}#${n}`, says);
      }
    }
    return prs.map((n) => this.prFiles.get(`${repo}#${n}`) ?? []);
  }
}
