/** Why a queue's job failed, and when only a later reading of its agent's limits can say it. Plain TypeScript. */
import { AGY_USAGE_EVERY_MS } from './agy-usage.ts';
import type { QueueJob } from './queue-grants.ts';
import { allowanceProvider, classifyRunFailure, quotaResetAt, type RunFailure } from './queue-health.ts';
import type { AllowanceSnapshot } from './usage-allowance.ts';

/** B-492-T01: how long a window named without its share holds a queue. */
const UNKNOWN_SHARE_MS = 60 * 60_000;

/** The cause a job's end recorded, else its reason read. */
export function jobCause(job: QueueJob): RunFailure['cause'] {
  const known =
    job.cause && job.cause !== 'cancelled' && job.cause !== 'session-resume' && job.cause !== 'package'
      ? job.cause
      : null;
  return known ?? classifyRunFailure(job.runner, job.reason ?? '').cause;
}

/**
 * B-492-T01: whether only a later reading can say if its quota stopped an Antigravity job, and until when to wait:
 * the last reading is older than the job's end (two readings' time at most), or it names a window without its share,
 * which may be used up (until that window's reset, an hour at most). Null when there is nothing to wait for, as with no reading.
 */
export function agyReadingDue(
  job: QueueJob,
  now: Date,
  allowances: readonly AllowanceSnapshot[],
): { until: string; unknown: boolean } | null {
  if (job.runner !== 'antigravity' || !job.ended || job.resetAt) return null;
  if (!['crash', 'check-unfinished', 'quota', 'rate-limit'].includes(jobCause(job))) return null;
  const provider = allowanceProvider(job.runner, job.model);
  const reading = allowances.find((s) => s.provider === provider);
  if (!reading) return null;
  const ended = Date.parse(job.ended);
  const due = (until: number, unknown: boolean) =>
    until > now.getTime() ? { until: new Date(until).toISOString(), unknown } : null;
  if (Date.parse(reading.observedAt) < ended) return due(ended + 2 * AGY_USAGE_EVERY_MS, false);
  if (quotaResetAt(provider, [reading], ended)) return null;
  const reset = Math.max(0, ...(reading.unknown ?? []).map((w) => Date.parse(w.resetsAt ?? '') || 0));
  return due(Math.min(reset, ended + UNKNOWN_SHARE_MS), true);
}
