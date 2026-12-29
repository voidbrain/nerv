/** How a coding job's run ended: its cause for the queue, and its row in the history. Plain TypeScript. */
import type { CodingRunEnd } from './coding-job-history.ts';
import type { jobBranchWork, CodingJobResult } from './coding-job.ts';
import type { JobEnd } from './queue-grants.ts';
import { classifyRunFailure } from './queue-health.ts';
import { NEEDS_ATTENTION } from './session-limit-resume.ts';
import { GitSettingsUndecided } from './shared-git-config.ts';

/** B-564-T03: the job holds its repository meanwhile, so a git that hangs ends at this time. */
export const AFTER_JOB_MS = 120_000;

/** B-564-T03: what git said, or that it was stopped at the time limit. */
export const gitFailure = (e: unknown, signal: AbortSignal): string =>
  signal.aborted ? 'git did not answer in time' : e instanceof Error ? e.message : String(e);

/**
 * F-221-T01: why a run ended, from the result's own fields: a limit whose session resumes itself (handed off, not a
 * needs-attention), a limit, a stop, or the runner's error; never the agent's summary.
 */
export function jobEnd(agent: string, res: CodingJobResult, limited: string | undefined): JobEnd {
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
export function jobCameTo(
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

/** B-614: the job cannot go on: its folder is gone, its work was changed meanwhile, its spending limit is used up. */
export class NotResumedError extends Error {}

/** Why a run that threw before it had a result ended. */
export const thrownEnd = (agent: string, err: unknown): JobEnd => ({
  cause:
    err instanceof NotResumedError
      ? 'not-resumed'
      : err instanceof GitSettingsUndecided
        ? 'git-settings'
        : classifyRunFailure(agent, err instanceof Error ? err.message : String(err)).cause,
});
