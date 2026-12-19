/**
 * F-170-T34: the one forecast source every view reads (the Timeline, Your turn, the Summary, the river, the backlog, the
 * work graph and the baselines): the measured speed, the saved settings and each provider's weekly allowance (F-170-T25)
 * with each queue's agent. A view forecasts its own steps with this plan, so a step lands on the same date in every
 * view. Plain TypeScript, no I/O.
 */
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

/** What the forecast is read from: the saved settings, the service's measures, the usage snapshots and the jobs. */
export interface ForecastSources {
  saved: Partial<ForecastSettings>;
  queuesRan: number;
  landingHours?: number | null;
  landingRepos?: Readonly<Record<string, number | null>>;
  usage: readonly UsageProvider[];
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'billing' | 'started'>[];
  /** F-185-T24: the queues' stored controls (F-164-T93); a stopped queue is one queue fewer. None read: none. */
  controls?: readonly QueueControlState[];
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

/** The speed, settings and allowances measured on every node of the graph (`nodes`, not a view's filtered set). */
export function forecastPlan(
  nodes: readonly WorkGraphNode[],
  src: ForecastSources,
  now: number,
): { speed: Speed; settings: ForecastSettings; allowances: ProviderAllowance[] } {
  const speed = measuredSpeed(nodes, now, src.queuesRan, src.landingHours, src.landingRepos);
  const allowances = providerAllowances(src.usage, landedByProvider(nodes, src.jobs, now), now);
  const settings = forecastSettings(speed, src.saved);
  // F-185-T24 (owner 2026-12-16, "1800 lowers"): a stopped queue lowers the count, a paused one stays counted.
  // B-434-T02: the running queues keep their own numbers: their providers are named by number from all the queues set,
  // and the forecast books and labels by queueNumbers.
  const controls = src.controls ?? [];
  const queues = forecastQueues(settings.queues, controls);
  const queueNumbers = runningQueues(settings.queues, controls);
  return { speed, allowances, settings: withAllowance({ ...settings, queues, queueNumbers }, allowances, now) };
}
