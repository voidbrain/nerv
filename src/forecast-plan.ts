/**
 * F-170-T34: the one forecast source every view reads (the Timeline, Your turn, the Summary, the river, the backlog, the
 * work graph and the baselines): the measured speed, the saved settings and each provider's weekly allowance (F-170-T25)
 * with each queue's agent. A view forecasts its own steps with this plan, so a step lands on the same date in every
 * view. Plain TypeScript, no I/O.
 */
import { heldElsewhere, heldSteps, type KeptStep } from './batch-river.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import { forecastSettings, measuredSpeed, type ForecastSettings, type Speed } from './forecast.ts';
import type { WorkGraphNode } from './live-index.ts';
import {
  allowancePlan,
  landedByProvider,
  providerAllowances,
  queueRunners,
  type PlanUpgrade,
  type ProviderAllowance,
} from './provider-allowance.ts';
import { forecastQueues, runningQueues, type QueueControlState } from './queue-runs.ts';
import type { UsageProvider } from './usage-allowance.ts';

/** B-612-T04: a queue's latest store batch, as far as the forecast needs it. */
export interface HeldBatchInput {
  queue: number;
  steps: readonly KeptStep[];
  closing?: { sweep: string } | null;
}

/** What the forecast is read from: the saved settings, the service's measures, the usage snapshots and the jobs. */
export interface ForecastSources {
  saved: Partial<ForecastSettings>;
  queuesRan: number;
  landingHours?: number | null;
  landingRepos?: Readonly<Record<string, number | null>>;
  /**
   * F-258-T10: every step read, which the speed is measured on whatever a filter leaves on the page, and whether the
   * finished ones are still missing. Absent: the steps given.
   */
  measured?: { nodes: readonly WorkGraphNode[]; unread?: Speed['unread'] } | null;
  usage: readonly UsageProvider[];
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'billing' | 'started'>[];
  /** F-185-T24: the queues' stored controls (F-164-T93); a stopped queue is one queue fewer. None read: none. */
  controls?: readonly QueueControlState[];
  /** B-612-T04: each queue's latest store batch (GET /api/live-index/queue-batches), for queues above the number. */
  batches?: readonly HeldBatchInput[];
}

/** The settings with each queue's provider and the allowances; the what-if's agent choice and upgrade on top. */
export function withAllowance(
  settings: ForecastSettings,
  allowances: readonly ProviderAllowance[],
  now: number,
  agents: Readonly<Record<number, string>> = {},
  upgrade: PlanUpgrade | null = null,
): ForecastSettings {
  // B-434-T02: the queues are named by number, so up to the highest one that runs, a stopped earlier queue or not.
  const all = { ...settings, queues: Math.max(settings.queues, ...(settings.queueNumbers ?? [])) };
  const runners = queueRunners(all, settings.nights ?? [], now, agents);
  return { ...settings, allowance: allowancePlan(runners, allowances, upgrade) };
}

/** The speed, settings and allowances measured on every step read (`measured`, not a view's filtered set). */
export function forecastPlan(
  nodes: readonly WorkGraphNode[],
  src: ForecastSources,
  now: number,
): { speed: Speed; settings: ForecastSettings; allowances: ProviderAllowance[] } {
  const all = src.measured?.nodes ?? nodes;
  const unread = src.measured?.unread;
  const speed: Speed = {
    ...measuredSpeed(all, now, src.queuesRan, src.landingHours, src.landingRepos),
    ...(unread ? { unread } : {}),
  };
  const allowances = providerAllowances(src.usage, landedByProvider(all, src.jobs, now, speed.medianRatio), now);
  const settings = forecastSettings(speed, src.saved);
  // F-185-T24 (owner 2026-12-16, "1800 lowers"): a stopped queue lowers the count, a paused one stays counted.
  // B-434-T02: the running queues keep their own numbers: their providers are named by number from all the queues set,
  // and the forecast books and labels by queueNumbers.
  const controls = src.controls ?? [];
  const savedQueues = settings.queues;
  const nights = new Set((settings.nights ?? []).map((n) => n.queue));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const above = new Map<number, readonly KeptStep[]>();
  for (const b of src.batches ?? []) {
    if (b.queue <= savedQueues || nights.has(b.queue)) continue;
    if (b.closing && b.closing.sweep !== 'open') continue;
    if (heldSteps(b.steps, byId) > 0) above.set(b.queue, b.steps);
  }
  const held: Record<number, string[]> = {};
  for (const [step, q] of heldElsewhere(above, savedQueues, controls)) (held[q] ??= []).push(step);
  const queues = forecastQueues(savedQueues, controls);
  const queueNumbers = runningQueues(savedQueues, controls);
  return {
    speed,
    allowances,
    settings: withAllowance(
      { ...settings, queues, queueNumbers, ...(Object.keys(held).length ? { held } : {}) },
      allowances,
      now,
    ),
  };
}
