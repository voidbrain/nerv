/**
 * F-170-T25: each provider's weekly allowance in agent hours, and the cap it puts on the forecast (owner 2026-12-08,
 * "2 ok"; 2026-12-14, "T25 ok"). A provider's allowance is the agent hours its jobs landed in the last 7 days divided by
 * the share of its week used (the usage snapshot behind the header's rings). Each queue names its agent, so a queue's
 * hours count against that agent's provider; a week whose allowance runs out moves the next step to the week after. A
 * provider with no landed work or no weekly window reads "allowance unknown" and puts no cap. Plain TypeScript, no I/O.
 */
import type { CodingJobSummary } from './coding-job-output.ts';
import { doneHours } from './real-hours.ts';
import { isOwnersStep, type WorkGraphNode } from './live-index.ts';
import type { UsageProvider } from './usage-allowance.ts';
import { runRows, type RunSettings } from './queue-runs.ts';
import { holdingWindow } from './window-hold.ts';

const DAY = 86_400_000;
export const WEEK = 7 * DAY;
/** The weekly window of a usage snapshot, in minutes. */
const WEEK_MINUTES = 10_080;
/** Runners whose models run on this machine: no provider, no allowance. */
const LOCAL = new Set(['opencode', 'opencode-local']);
/** The agent a queue with no named run uses, and the one a step no NERV job ran counts for. */
const DEFAULT_AGENT = 'claude';

/** The provider a job's or a queue's agent counts against; null for a local model or a job billed to API credit. */
export function providerOf(agent: string, billing?: string): string | null {
  return LOCAL.has(agent) || billing ? null : agent;
}

/** F-216-T11: the share used of the window that holds this agent's queues (`holdingWindow`) once it is at 90% or more; null below, or not measured. */
export function nearlyUsed(agent: string, usage: readonly UsageProvider[], now: number): number | null {
  const window = holdingWindow(usage.find((p) => p.provider === agent)?.windows ?? []);
  if (!window || window.stale || window.usedPercent < 90) return null;
  return window.resetsAt && Date.parse(window.resetsAt) <= now ? null : Math.round(window.usedPercent);
}

/**
 * Agent hours landed in the last 7 days by provider: each agent step closed or implemented then counts its actual
 * hours (else its estimate by the measured `ratio`) for the agent of the newest coding job on it; a step no NERV job ran counts for Claude (most
 * steps land from sessions outside NERV, and an unnamed queue runs Claude).
 */
export function landedByProvider(
  nodes: readonly WorkGraphNode[],
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'billing' | 'started'>[],
  now: number,
  ratio = 1,
): Record<string, number> {
  const newest = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) {
    if (!j.stepId) continue;
    const key = `${j.repoId}:${j.stepId}`;
    if ((newest.get(key)?.started ?? '') < j.started) newest.set(key, j);
  }
  const out: Record<string, number> = {};
  for (const n of nodes) {
    if (n.kind !== 'step' || isOwnersStep(n)) continue;
    const landed = Date.parse(n.closedOn ?? n.implementedOn ?? '');
    if (!Number.isFinite(landed) || landed < now - WEEK || landed > now) continue;
    const job = newest.get(n.id);
    const provider = job ? providerOf(job.agent, job.billing) : DEFAULT_AGENT;
    if (provider) out[provider] = Math.round(((out[provider] ?? 0) + doneHours(n, ratio)) * 10) / 10;
  }
  return out;
}

export interface ProviderAllowance {
  provider: string;
  /** Agent hours a week; null: allowance unknown (no landed work, no weekly window or nothing used yet). */
  hours: number | null;
  /** The share of this week used, 0 to 1. */
  used: number;
  /** When this week resets (epoch ms); null when the snapshot does not say. */
  resetsAt: number | null;
}

/** Each snapshot provider's allowance from its weekly window and the hours its jobs landed in 7 days. */
export function providerAllowances(
  usage: readonly UsageProvider[],
  landed: Readonly<Record<string, number>>,
  now: number,
): ProviderAllowance[] {
  return usage.map((p) => {
    // B-439-T07: a week the usage view marks stale (older than the week, or past its reset) is unknown, never gated on;
    // so is one whose reset passed after the view was read.
    const found = p.windows.find((w) => w.windowMinutes === WEEK_MINUTES);
    const over = found?.resetsAt ? Date.parse(found.resetsAt) <= now : false;
    const week = found?.stale || over ? undefined : found;
    const share = (week?.usedPercent ?? 0) / 100;
    const resetsAt = week?.resetsAt ? Date.parse(week.resetsAt) : null;
    const hours = landed[p.provider] ?? 0;
    return {
      provider: p.provider,
      hours: week && resetsAt !== null && share > 0 && hours > 0 ? Math.round((hours / share) * 10) / 10 : null,
      used: share,
      resetsAt,
    };
  });
}

/** A temporary plan upgrade: the provider's allowance times `factor` for `weeks` weeks from week `from` (0: this one). */
export interface PlanUpgrade {
  provider: string;
  factor: number;
  from: number;
  weeks: number;
}

/** What the forecast caps by: the provider of each queue (by number, day and night alike) and each allowance. */
export interface AllowancePlan {
  /** A queue's provider; null for a local model; a queue not named here puts no cap. */
  queues: Readonly<Record<number, string | null>>;
  providers: readonly ProviderAllowance[];
  upgrade?: PlanUpgrade;
}

/** The weekly hours booked per provider while the forecast walks the steps; one per schedule run. */
export class AllowanceBook {
  private readonly used = new Map<string, Map<number, number>>();
  /** B-636: per provider, the first week a step with a missing estimate, or a place that hangs on one, was booked in. */
  private readonly unsure = new Map<string, number>();
  private readonly plan: AllowancePlan | undefined;
  constructor(plan: AllowancePlan | undefined) {
    this.plan = plan;
  }

  private cap(queue: number) {
    // A queue the plan does not name (an owner's queue past the set) runs Claude, as an unnamed day queue does.
    const provider = this.plan ? (queue in this.plan.queues ? this.plan.queues[queue] : DEFAULT_AGENT) : null;
    const a = provider ? this.plan!.providers.find((p) => p.provider === provider) : undefined;
    return a && a.hours !== null && a.resetsAt !== null
      ? (a as ProviderAllowance & { hours: number; resetsAt: number })
      : null;
  }

  /** Week 0 ends at the reset; week k starts k - 1 weeks after it. */
  private static week(t: number, resetsAt: number): number {
    return t < resetsAt ? 0 : Math.floor((t - resetsAt) / WEEK) + 1;
  }

  private room(a: ProviderAllowance & { hours: number }, k: number): { left: number; used: number } {
    const u = this.plan!.upgrade;
    const factor = u && u.provider === a.provider && k >= u.from && k < u.from + u.weeks ? u.factor : 1;
    const used = this.used.get(a.provider)?.get(k) ?? (k === 0 ? a.used * a.hours : 0);
    return { left: a.hours * factor - used, used };
  }

  /**
   * The earliest start at or after `t` whose week still has room for `hours` on this queue's provider: a week already
   * used up moves it to the start of the next week with room. An empty week takes a step larger than its allowance.
   */
  start(queue: number, t: number, hours: number): number {
    const a = this.cap(queue);
    if (!a) return t;
    for (let k = AllowanceBook.week(t, a.resetsAt); k < 520; k++) {
      const r = this.room(a, k);
      if (r.used <= 0 || hours <= r.left)
        return k === AllowanceBook.week(t, a.resetsAt) ? t : a.resetsAt + (k - 1) * WEEK;
    }
    return t;
  }

  /** Counts `hours` against the week of `t` on this queue's provider. */
  book(queue: number, t: number, hours: number): void {
    const a = this.cap(queue);
    if (!a) return;
    const k = AllowanceBook.week(t, a.resetsAt);
    const weeks = this.used.get(a.provider) ?? new Map<number, number>();
    weeks.set(k, this.room(a, k).used + hours);
    this.used.set(a.provider, weeks);
  }

  /** B-636: from the week of `t` on, this queue's provider may have less room than booked (a missing estimate). */
  doubt(queue: number, t: number): void {
    const a = this.cap(queue);
    if (!a) return;
    const k = AllowanceBook.week(t, a.resetsAt);
    this.unsure.set(a.provider, Math.min(k, this.unsure.get(a.provider) ?? k));
  }
  doubted(queue: number, t: number): boolean {
    const a = this.cap(queue);
    return !!a && AllowanceBook.week(t, a.resetsAt) >= (this.unsure.get(a.provider) ?? Infinity);
  }
}

/**
 * Each queue's agent by number: a day queue's + Queue run, else Claude (the queues run Claude sessions unless a run
 * names another agent); a night queue's own runner; the what-if's choice over both.
 */
export function queueRunners(
  settings: RunSettings,
  nights: readonly { queue: number; runner: string }[],
  now: number,
  edits: Readonly<Record<number, string>>,
): Record<number, string> {
  const out: Record<number, string> = {};
  for (const a of runRows(settings, now)[0]!.agents) out[a.queue] = a.run?.runner ?? DEFAULT_AGENT;
  for (const n of nights) out[n.queue] = n.runner;
  for (const [q, runner] of Object.entries(edits)) if (q in out) out[Number(q)] = runner;
  return out;
}

/** The plan the forecast caps by: each queue's agent as its provider (none for a local model) and the upgrade. */
export function allowancePlan(
  runners: Readonly<Record<number, string>>,
  providers: readonly ProviderAllowance[],
  upgrade: PlanUpgrade | null,
): AllowancePlan {
  const queues: Record<number, string | null> = {};
  for (const [q, runner] of Object.entries(runners)) queues[Number(q)] = providerOf(runner);
  return { queues, providers, ...(upgrade ? { upgrade } : {}) };
}

/** "Claude: 20 h a week, 40% used", or "Codex: allowance unknown", in the page's words. */
export function allowanceText(
  a: ProviderAllowance,
  t: Readonly<Record<'tlAllowance' | 'tlAllowanceUnknown', string>>,
): string {
  const p = a.provider.charAt(0).toUpperCase() + a.provider.slice(1);
  return a.hours === null
    ? t.tlAllowanceUnknown.replace('{p}', p)
    : t.tlAllowance
        .replace('{p}', p)
        .replace('{h}', String(a.hours))
        .replace('{u}', String(Math.round(a.used * 100)));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The what-if's upgrade after one field changed, kept in the fields' ranges (× 1.5 to 20 in halves, from week 0 to 7,
 * 1 to 12 whole weeks); an empty provider removes it, a value that is not a number or below week 0 changes nothing.
 */
export function upgradeWith(current: PlanUpgrade | null, part: Partial<PlanUpgrade>): PlanUpgrade | null {
  if (part.provider === '') return null;
  const next = { ...(current ?? { provider: '', factor: 2, from: 0, weeks: 1 }), ...part };
  if (!next.provider || ![next.factor, next.from, next.weeks].every(Number.isFinite) || next.from < 0) return current;
  return {
    provider: next.provider,
    factor: clamp(Math.round(next.factor * 2) / 2, 1.5, 20),
    from: clamp(Math.round(next.from), 0, 7),
    weeks: clamp(Math.round(next.weeks), 1, 12),
  };
}
