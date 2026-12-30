/**
 * F-258-T10: the hours the forecast counts and those the queues' batches weigh: the working time to expect of a step, and the measured
 * speed behind it. Waiting for a merge is never in them. Plain TypeScript, no I/O.
 */
import type { Speed } from './forecast.ts';
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import { doneHours } from './real-hours.ts';
import { MIN_SAMPLES } from './step-actuals.ts';

const DAY = 86_400_000;
/** A step's hours left: the owner's for an owner step, else the agent's. */
export const stepHours = (n: WorkGraphNode): number | null =>
  isOwnersStep(n) ? (n.ownerHours ?? n.remainingHours) : (n.remainingHours ?? n.agentHours);
/**
 * The hours a batch or a night weighs a step by: as it was planned, before its hours were counted anew. A batch holds
 * as many jobs as it did, however few minutes they work.
 */
export const plannedHours = (n: WorkGraphNode): number | null =>
  n.hoursRecount ? n.hoursRecount.before : stepHours(n);
/** Since when hours are counted anew; the same open work now and as it was counted before; the steps that had no hours. */
export interface NewCount {
  on: string;
  now: number;
  before: number;
  none: number;
}
/**
 * What the new way of counting changed in the agents' open work, so a lower figure is not read as work done; null while
 * no open step is counted anew. Finished work and the owner's own steps are not in it; a step without hours before has
 * nothing to compare, so it is only counted.
 */
export function newCount(nodes: readonly WorkGraphNode[]): NewCount | null {
  const open = nodes.filter(
    (n) => n.kind === 'step' && n.state !== 'done' && n.status !== 'implemented' && !isOwnersStep(n),
  );
  const on = open.flatMap((n) => n.hoursRecount?.on ?? []).sort()[0];
  if (!on) return null;
  const had = open.filter((n) => plannedHours(n) !== null);
  const sum = (of: (n: WorkGraphNode) => number | null) =>
    Math.round(had.reduce((t, n) => t + (of(n) ?? 0), 0) * 100) / 100;
  return { on, now: sum(stepHours), before: sum(plannedHours), none: open.length - had.length };
}
/** The least an agent step is estimated at (F-258-T10). */
const LEAST_HOURS = 0.05;
/**
 * F-258-T10: the working time to expect of an agent step: its hours left by the measured `ratio` of real to estimated
 * hours, except hours that already come from closed steps. Waiting for a merge is never in it.
 */
export function workHours(n: WorkGraphNode, ratio: number, median = ratio): number {
  const hours = stepHours(n) ?? 0;
  // The spread of a range (the high ratio over the median) stays.
  if (n.hoursFrom === 'samples') return hours * (ratio / median);
  return Math.max(Math.min(hours, LEAST_HOURS), hours * ratio);
}
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;

/** Speed and estimate ratios from the graph's own closed steps. */
export function measuredSpeed(
  nodes: readonly WorkGraphNode[],
  now: number,
  queuesRan?: number,
  landingHours?: number | null,
  landingRepos?: Readonly<Record<string, number | null>>,
): Speed {
  const since = now - 14 * DAY;
  const recent: WorkGraphNode[] = [];
  const ratios: number[] = [];
  for (const n of nodes) {
    if (n.kind !== 'step' || isOwnersStep(n)) continue;
    const landed = Date.parse(n.closedOn ?? n.implementedOn ?? '');
    const actual = n.actualHours;
    // Closing sets the hours left to 0: the first estimate is what the real hours are held against.
    const estimate = n.agentHours || n.firstHours || n.estimate || 0;
    if (Number.isFinite(landed) && landed >= since && landed <= now) recent.push(n);
    if (actual !== null && actual > 0 && estimate > 0) ratios.push(actual / estimate);
  }
  ratios.sort((a, b) => a - b);
  const enough = ratios.length >= MIN_SAMPLES;
  const medianRatio = enough ? quantile(ratios, 0.5) : 1;
  const hours = recent.reduce((t, n) => t + doneHours(n, medianRatio), 0);
  // One that rounds to 0 measures nothing.
  const total = Math.round((hours / 14) * 10) / 10 || null;
  return {
    hoursPerDay: Math.round((hours / 14 / (queuesRan ?? 1)) * 10) / 10 || null,
    ...(queuesRan === undefined ? {} : { queuesRan, measuredTotal: total }),
    medianRatio,
    highRatio: enough ? Math.max(quantile(ratios, 0.8), quantile(ratios, 0.5)) : 1.5,
    samples: ratios.length,
    ...(landingHours === undefined ? {} : { landingHours }),
    ...(landingRepos === undefined ? {} : { landingRepos }),
  };
}
