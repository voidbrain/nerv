/**
 * F-191-T27: a coding job that Send to an agent started works for an open PR: it starts at that PR's own branch, and its
 * commits go onto it through NERV's own card, never into a second PR. Which PR it is comes from the start the owner
 * approved and from GitHub, never from the agent's words. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import {
  besideJobsGitEnv,
  freshDefaultRef,
  jobBranchCommits,
  SUBMODULES_TOO,
  type AllowedCodingRepo,
} from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import type { CodingJobDeps, CodingPrProposal } from './coding-job-runner.ts';
import { codingJobWorktree } from './coding-job-view.ts';
import { cut } from './job-pr.ts';
import { gh as github, writeRefusal } from './github-actions.ts';
import { parsePrState, PR_VIEW_FIELDS } from './pr-state.ts';
import { inTurn } from './shared-git-config.ts';

/** A job for a PR is one task for that PR: a step or a lane would name, count or judge its commits as their own. */
export function onPrOnly(input: { pr?: number; stepId?: string; steps?: string[]; laneId?: string }): void {
  if (input.stepId !== undefined || input.steps !== undefined || input.laneId !== undefined)
    throw new Error('A job for an open PR has no step, steps or lane.');
  if (!Number.isSafeInteger(input.pr) || input.pr! <= 0) throw new Error('pr must be a whole number above 0.');
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS coding_job_prs(
  job_id TEXT PRIMARY KEY,
  pr INTEGER NOT NULL,
  branch TEXT)`;
const READ_MS = 20_000;
const FETCH_MS = 2 * 60_000;
/** What a card names one by one; the rest is counted. */
const NAMED = { commits: 10, files: 30 };
/** The bytes a card takes for each of its three parts, well under what the ledger holds. */
const PART = 1_500;

export class JobsOnPrs {
  private readonly db: DatabaseSync;
  private readonly deps: Partial<Pick<CodingJobDeps, 'gh' | 'allowlist'>>;
  constructor(db: DatabaseSync, deps: Partial<Pick<CodingJobDeps, 'gh' | 'allowlist'>> = {}) {
    this.db = db;
    this.deps = deps;
    db.exec(SCHEMA);
  }

  /** The job starts for this PR; its branch is known once GitHub has answered (`startRef`). */
  add(jobId: string, pr: number): void {
    this.db.prepare('INSERT INTO coding_job_prs(job_id, pr) VALUES(?, ?)').run(jobId, pr);
  }

  /** The PR a job works for, if any. */
  of(jobId: string): { pr: number; branch: string | null } | undefined {
    return this.db.prepare('SELECT pr, branch FROM coding_job_prs WHERE job_id = ?').get(jobId) as
      { pr: number; branch: string | null } | undefined;
  }

  /**
   * Where the first run of a job for a PR starts: at the head of the PR's own branch, fetched now with the default branch
   * it is to be merged with. Nothing for any other job or a later run. Throws when the PR takes no push.
   */
  async startRef(repo: AllowedCodingRepo, jobId: string): Promise<{ startRef?: string }> {
    const job = this.of(jobId);
    if (!job || job.branch !== null) return {};
    const { gh } = this.deps;
    const view = ['pr', 'view', String(job.pr), '--repo', `voidbrain/${repo.id}`, '--json', PR_VIEW_FIELDS];
    const pr = parsePrState(repo.id, job.pr, JSON.parse(gh ? gh(view, repo.localPath) : await github(view, READ_MS)));
    const why = writeRefusal(pr, pr.head, repo.defaultBranch);
    if (why) throw new Error(why);
    // A name git could read as an option or as more than one ref.
    if (!/^[\w][\w./+#@-]*$/.test(pr.headBranch))
      throw new Error(`${repo.id}#${job.pr} has a branch NERV cannot name.`);
    await inTurn('fetch', resolve(repo.localPath), async () => {
      await freshDefaultRef(repo.localPath, repo.defaultBranch, FETCH_MS);
      await freshDefaultRef(repo.localPath, pr.headBranch, FETCH_MS);
    });
    const there = await gitOf(repo)('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${pr.headBranch}`);
    if (there !== pr.head) throw new Error(`${repo.id}#${job.pr} got a new commit just now: send it again.`);
    this.db.prepare('UPDATE coding_job_prs SET branch = ? WHERE job_id = ?').run(pr.headBranch, jobId);
    return { startRef: pr.head };
  }

  /**
   * The card's arguments for what a job adds to its PR, all read by NERV; null for a job that has no PR, undefined when
   * it adds no commit. The commits are the ones neither the PR nor the default branch has: a merge brings many along.
   */
  async card(
    repo: AllowedCodingRepo,
    jobId: string,
    worktreePath: string,
    signal: AbortSignal = AbortSignal.timeout(30_000),
  ): Promise<CodingPrProposal['args'] | null | undefined> {
    const job = this.of(jobId);
    if (!job?.branch) return null;
    const branch = `coding/${jobId}`;
    const { base, head, stat } = await jobBranchCommits(repo, branch, signal);
    const git = gitOf(repo, signal);
    const lines = (text: string) => text.split('\n').filter(Boolean);
    const own = lines(await git('rev-list', head, `^refs/remotes/origin/${job.branch}`, `^${base}`));
    if (!own.length) return undefined;
    const named: string[] = [];
    const files = new Set<string>();
    for (const commit of own.slice(0, NAMED.commits)) {
      const [, subject = ''] = (await git('rev-list', '--max-count=1', '--format=%s', commit)).split('\n');
      named.push(`${commit.slice(0, 8)} ${plain(subject).slice(0, 100)}`);
      // Of a merge, the files that are not what git's own merge of the two sides gives: what the job resolved or wrote,
      // and what it left out of either side. Git compares so for two parents only; for more, what differs from each.
      const parents = (await git('rev-list', '--parents', '--max-count=1', commit)).split(' ').length - 1;
      const how = parents > 2 ? '-c' : '--remerge-diff';
      const changed = ['diff-tree', '-r', '--root', how, '--no-commit-id', '--name-only', ...SUBMODULES_TOO, commit];
      for (const file of lines(await git('-c', 'core.quotePath=true', ...changed))) files.add(plain(file));
    }
    const list = (all: readonly string[], count: number, max: number) =>
      [...all.slice(0, max), ...(count > max ? [`and ${count - max} more`] : [])].join('\n');
    return {
      worktreePath,
      branch,
      baseBranch: repo.defaultBranch,
      title: `Add coding job ${jobId} to ${repo.id}#${job.pr}`,
      body: '',
      diffSummary: [
        `Commits (${own.length}):\n${cut(list(named, own.length, NAMED.commits), PART)}`,
        `Files they change (${files.size}):\n${cut(list([...files], files.size, NAMED.files), PART) || 'none beyond a plain merge'}`,
        `The PR after it, against ${repo.defaultBranch}:\n${cut(stat, PART)}`,
      ].join('\n\n'),
      head,
      existingPrUrl: `https://github.com/voidbrain/${repo.id}/pull/${job.pr}`,
      prBranch: job.branch,
    };
  }

  /**
   * Any push asked for a job's branch (the job view's button, a chat): of a job for a PR it is the same card, with the PR
   * NERV started the job for, whatever the request says; every other push stays as it was asked.
   */
  async ownPush<T extends { args: Record<string, unknown> }>(proposal: T): Promise<T> {
    const jobId = /^coding\/([\w-]+)$/.exec(String(proposal.args.branch).trim())?.[1];
    if (!jobId || !this.of(jobId)) return proposal;
    const at = (r: AllowedCodingRepo) => codingJobWorktree(resolve(r.localPath), jobId);
    const repo = this.deps.allowlist?.().find((r) => at(r) === resolve(String(proposal.args.worktreePath)));
    const args = repo && (await this.card(repo, jobId, at(repo)));
    if (!args) throw new Error(`Coding job ${jobId} has no new commit for its pull request: there is nothing to push.`);
    return { ...proposal, args };
  }
}

/** The agent's words on one line, without a secret or a character that hides or turns text. */
const plain = (text: string) => redactOutput(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

/** Git in the repository's own checkout, never through the job's worktree, as `jobBranchCommits` runs it. */
function gitOf(repo: AllowedCodingRepo, signal: AbortSignal = AbortSignal.timeout(30_000)) {
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  return async (...args: string[]) =>
    (
      await promisify(execFile)('git', ['-C', resolve(repo.localPath), ...args], { encoding: 'utf8', env, signal })
    ).stdout.trim();
}
