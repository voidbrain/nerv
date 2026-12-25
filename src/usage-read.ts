/** The agents' allowances as they are now, for the header's rings (`GET /api/usage`) and a paired panel (F-011-T11). */
import type { StoreApi } from './runtime-api.ts';
import { limitHolds, readAllowances, usageView, type AllowanceSnapshot, type UsageView } from './usage-allowance.ts';

const DAY = 86_400_000;

export async function readUsage(store: StoreApi, usageStore: string): Promise<UsageView> {
  const hit = store.codexLimitHit?.() ?? null;
  // B-512-T01: a Codex job by hand is in no queue table: one that started after the limit and got through ends it.
  const byHand = hit ? await Promise.resolve(store.codingJobList?.() ?? []).catch(() => []) : [];
  const through = byHand.some((j) => j.agent === 'codex' && j.state === 'completed' && j.started > hit!.at);
  const codexLimit = !through && limitHolds(hit, Date.now()) ? hit : null;
  const agy = store.agyUsage?.() ?? null;
  let snapshots: AllowanceSnapshot[] = agy?.snapshots ?? [];
  try {
    snapshots = [...readAllowances(usageStore), ...snapshots];
  } catch {
    // B-512-T01, B-439-T09: with no store at all, a Codex limit failure or an answer of agy is still a reading.
    if (!codexLimit && !agy) return { state: 'unavailable', reason: 'No allowance snapshots in the work-usage store.' };
  }
  const credit = store.apiCreditGrants?.();
  return usageView(
    snapshots,
    Date.now(),
    store.runnerLastStarts?.(),
    credit?.grants,
    credit?.spentSince,
    codexLimit,
    agy?.state,
  );
}

const agentName = (provider: string) => (provider.charAt(0).toUpperCase() + provider.slice(1)).slice(0, 15);

/** What a small screen shows of it: at most three agents, the shortest two windows each; only readings that hold. */
export function panelUsage(view: UsageView, now: number) {
  if (view.state !== 'ready') return [];
  const left = (iso: string | null) => {
    const ms = Date.parse(iso ?? '') - now;
    return Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : null;
  };
  const agents = view.providers.map((p) => ({
    name: agentName(p.provider),
    limit: !!p.limitHit,
    windows: [
      ...p.windows
        .filter((w) => !w.stale)
        .map((w) => ({ ...w, used: Math.round(w.usedPercent), pace: w.expectedPercent, over: w.tone === 'danger' })),
      ...(p.unknown ?? []).map((w) => ({ ...w, used: null, pace: null, over: false })),
    ]
      .sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity))
      .slice(0, 2)
      .map(({ letter, used, pace, over, resetsAt }) => ({ letter, used, pace, over, resetS: left(resetsAt) })),
  }));
  // One without a reading is shown as such, never silently missing.
  const none = view.noLimit.map((n) => ({ name: agentName(n.provider), limit: false, windows: [] }));
  return [...agents, ...none].slice(0, 3);
}

/** The Claude API credit NERV counts (config.json apiCredit.grants), together, with the days to the first end. */
export function panelCredit(view: UsageView, now: number) {
  const grants = view.state === 'ready' ? (view.apiCredit ?? []).filter((g) => !g.expired) : [];
  if (!grants.length) return null;
  const sum = (of: (g: (typeof grants)[number]) => number) =>
    Math.max(0, Math.round(grants.reduce((n, g) => n + of(g), 0) * 100));
  // The last day a grant is good counts whole, in UTC.
  const end = Math.min(...grants.map((g) => Date.parse(g.expires) + DAY));
  return {
    leftCents: sum((g) => g.leftUsd),
    totalCents: sum((g) => g.usd),
    days: Math.max(0, Math.floor((end - now) / DAY)),
  };
}
