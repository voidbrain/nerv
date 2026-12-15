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
import type { UsageProvider } from './usage-allowance.ts';

/** What the forecast is read from: the saved settings, the service's measures, the usage snapshots and the jobs. */
export interface ForecastSources {
  saved: Partial<ForecastSettings>;
  queuesRan: number;
  landingHours?: number | null;
  landingRepos?: Readonly<Record<string, number | null>>;
  usage: readonly UsageProvider[];
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'billing' | 'started'>[];
}

/** The settings with each queue's provider and the allowances; the what-if's agent choice and upgrade on top. */
export function withAllowance(
  settings: ForecastSettings,
  allowances: readonly ProviderAllowance[],
  now: number,
  agents: Readonly<Record<number, string>> = {},
  upgrade: PlanUpgrade | null = null,
): ForecastSettings {
  const runners = queueRunners(settings, settings.nights ?? [], now, agents);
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
  return { speed, allowances, settings: withAllowance(forecastSettings(speed, src.saved), allowances, now) };
}
