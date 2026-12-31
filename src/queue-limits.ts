/** config.json's limits for the queues and the coding jobs of one repository. Plain TypeScript. */
export interface QueueLimits {
  /** F-185-T11: a queue takes no new step while its repository has more open PRs than this (default 10). */
  queueOpenPrLimit?: number;
  /** F-239-T02: how many coding jobs may run in one repository at once (1 to 8, default 3; 1: one after the other). */
  codingJobsPerRepo?: number;
  /** F-239-T02: files that two jobs may both change, since they are only added to (default: src/job-rules.ts). */
  codingAddOnlyFiles?: string[];
  /** F-260-T01: no queue takes a new step while more check jobs than this wait on GitHub (default 40; 0: off). */
  queueWaitingChecksLimit?: number;
  /** B-582: the most a claude job on the subscription may use, in dollars at list price: not paid while extra use is off there (default 6). */
  claudeJobUsd?: number;
}
/** B-582 (owner 2026-12-31): with 3 dollars, 17 jobs were stopped with most of their work written. */
export const claudeJobLimitUsd = (limits: QueueLimits): number => limits.claudeJobUsd ?? 6;
/** A claude job that used more than this is told, and goes on. */
export const CLAUDE_JOB_LARGE_USD = 3;
export const QUEUE_LIMIT_KEYS = {
  queueOpenPrLimit: true,
  codingJobsPerRepo: true,
  codingAddOnlyFiles: true,
  queueWaitingChecksLimit: true,
  claudeJobUsd: true,
} as const;

/** The limits in `raw`, each checked. */
export function validateQueueLimits(raw: Record<string, unknown>): QueueLimits {
  const config: QueueLimits = {};
  if ('queueOpenPrLimit' in raw) {
    const limit = raw.queueOpenPrLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new Error('The open PR limit is a whole number from 1 to 1000.');
    config.queueOpenPrLimit = limit;
  }
  if ('codingJobsPerRepo' in raw) {
    const jobs = raw.codingJobsPerRepo;
    if (typeof jobs !== 'number' || !Number.isInteger(jobs) || jobs < 1 || jobs > 8)
      throw new Error('The coding jobs at once in one repository are a whole number from 1 to 8.');
    config.codingJobsPerRepo = jobs;
  }
  if ('codingAddOnlyFiles' in raw) {
    const files = raw.codingAddOnlyFiles;
    if (!Array.isArray(files) || files.length > 100 || files.some((x) => typeof x !== 'string' || !x || x.length > 200))
      throw new Error('codingAddOnlyFiles is a list of at most 100 file paths.');
    config.codingAddOnlyFiles = files as string[];
  }
  if ('queueWaitingChecksLimit' in raw) {
    const limit = raw.queueWaitingChecksLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > 1000)
      throw new Error('The waiting checks limit is a whole number from 0 (off) to 1000.');
    config.queueWaitingChecksLimit = limit;
  }
  if ('claudeJobUsd' in raw) {
    const usd = raw.claudeJobUsd;
    if (typeof usd !== 'number' || !(usd > 0 && usd <= 100))
      throw new Error('claudeJobUsd is a number of dollars above 0 to 100.');
    config.claudeJobUsd = usd;
  }
  return config;
}
