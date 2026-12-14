/**
 * F-170-T25: each provider's weekly allowance in agent hours, for the Timeline's provider what-if. Owner 2026-12-08
 * ("2 ok"): the agent hours landed in the last 7 days over the week's share used, from the usage snapshots behind the
 * header's usage rings. Owner 2026-12-14: the landed hours are split by the provider of each step's job; a provider
 * with no landed work or no snapshot reads "allowance unknown". Plain TypeScript, no I/O.
 */
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import type { UsageView } from './usage-allowance.ts';

/** The providers a queue can name: the subscriptions the usage rings read, and local models. */
export const PROVIDERS = ['claude', 'codex', 'antigravity', 'local'] as const;
export type Provider = (typeof PROVIDERS)[number];

export interface ProviderAllowance {
  /** Agent hours its jobs landed in the last 7 days. */
  landed: number;
  /** The week's share used (percent) in its newest snapshot; null without one. */
  used: number | null;
  /** The whole week in agent hours; null: allowance unknown. */
  weekHours: number | null;
}

const DAY = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** A coding job's provider: the API-credit runner (claude-sdk) bills no allowance, so it has none. */
export function jobProvider(agent: string): Provider | null {
  return agent === 'claude' || agent === 'codex' ? agent : agent === 'opencode' ? 'local' : null;
}

/** The agent hours landed in the last 7 days by provider: each step counts for the newest job that ran it. */
export function landedByProvider(
  nodes: readonly WorkGraphNode[],
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'started'>[],
  now: number,
): Record<string, number> {
  const newest = new Map<string, { agent: string; started: string }>();
  for (const j of jobs) {
    if (!j.stepId) continue;
    const id = `${j.repoId}:${j.stepId}`;
    if ((newest.get(id)?.started ?? '') < j.started) newest.set(id, j);
  }
  const out: Record<string, number> = {};
  for (const n of nodes) {
    if (n.kind !== 'step' || isOwnersStep(n)) continue;
    const landed = Date.parse(n.closedOn ?? n.implementedOn ?? '');
    if (!(landed >= now - 7 * DAY && landed <= now)) continue;
    const job = newest.get(n.id);
    const provider = job && jobProvider(job.agent);
    if (provider) out[provider] = round1((out[provider] ?? 0) + (n.actualHours ?? n.agentHours ?? 0));
  }
  return out;
}

/** The week's share used by provider: the weekly window (7 days) of each provider's newest snapshot. */
export function weeklyUsed(view: UsageView): Record<string, number> {
  if (view.state !== 'ready') return {};
  const out: Record<string, number> = {};
  for (const p of view.providers) {
    const week = p.windows.find((w) => w.windowMinutes === 10080);
    if (week) out[p.provider] = week.usedPercent;
  }
  return out;
}

/** Each provider's allowance: its week in agent hours, landed hours over the share used, when both are known. */
export function providerAllowances(
  landed: Readonly<Record<string, number>>,
  used: Readonly<Record<string, number>>,
): Record<Provider, ProviderAllowance> {
  const out = {} as Record<Provider, ProviderAllowance>;
  for (const p of PROVIDERS) {
    const hours = landed[p] ?? 0;
    const share = used[p] ?? null;
    out[p] = { landed: hours, used: share, weekHours: hours > 0 && share ? round1((hours / share) * 100) : null };
  }
  return out;
}
