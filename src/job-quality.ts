// Four figures of job quality (F-258-T18): tokens and minutes alone can look good while the work
// gets worse. Each figure is null when its data is missing, never zero.

const DAY_MS = 86_400_000;
const REPAIR_WINDOW_DAYS = 14;
const BASELINE_DAYS = 30;

export interface QualityJob {
  step: string;
  /** Calls the sandbox refused (F-258-T06); null when not counted. */
  refusedCalls: number | null;
}

export interface QualityStep {
  id: string;
  startedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  /** Jobs the step took until it finished. */
  jobs: number;
  /** Repairs that came back to the step after it closed. */
  repairs: readonly { at: string }[];
}

export interface QualitySample {
  at: string;
  value: number;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Share of closed steps that finished with one job. */
export function oneJobShare(steps: readonly QualityStep[]): number | null {
  const closed = steps.filter((s) => s.closedAt !== null);
  if (closed.length === 0) return null;
  return closed.filter((s) => s.jobs === 1).length / closed.length;
}

/** Mean refused calls per job, over the jobs that have a count. */
export function refusedCallsPerJob(jobs: readonly QualityJob[]): number | null {
  const counts = jobs.flatMap((j) => (j.refusedCalls === null ? [] : [j.refusedCalls]));
  if (counts.length === 0) return null;
  return counts.reduce((a, b) => a + b, 0) / counts.length;
}

/** Median minutes from a step's start to its merge. */
export function startToMergeMinutes(steps: readonly QualityStep[]): number | null {
  const minutes = steps.flatMap((s) => {
    if (s.mergedAt === null) return [];
    const span = (Date.parse(s.mergedAt) - Date.parse(s.startedAt)) / 60_000;
    return span >= 0 ? [span] : [];
  });
  return median(minutes);
}

/** Mean repairs in the two weeks after a close, over steps whose two weeks have passed. */
export function repairsAfterClose(steps: readonly QualityStep[], now: string): number | null {
  const window = REPAIR_WINDOW_DAYS * DAY_MS;
  const counts = steps.flatMap((s) => {
    if (s.closedAt === null) return [];
    const closed = Date.parse(s.closedAt);
    if (Date.parse(now) - closed < window) return [];
    return [s.repairs.filter((r) => Date.parse(r.at) >= closed && Date.parse(r.at) - closed <= window).length];
  });
  if (counts.length === 0) return null;
  return counts.reduce((a, b) => a + b, 0) / counts.length;
}

/** A figure's baseline: the median of its samples, once a month of them exists. */
export function baselineOf(samples: readonly QualitySample[], now: string): number | null {
  if (samples.length === 0) return null;
  const first = Math.min(...samples.map((s) => Date.parse(s.at)));
  if (Date.parse(now) - first < BASELINE_DAYS * DAY_MS) return null;
  return median(samples.map((s) => s.value));
}
