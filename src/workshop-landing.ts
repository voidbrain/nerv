// F-170-T24: how long a batch takes to land, from the coordinator's `trend_stats` read tool (coordinator:F-043-T01):
// the median of every repository's weekly leadHours (median hours from a PR opened to merged). F-170-T31 (owner
// 2026-12-11, "per repository"): each repository's own median too, once it has 4 weeks of merges. Plain TypeScript.

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** F-170-T31: with fewer weeks of merges than this a repository uses the all-repositories median. */
const MIN_WEEKS = 4;

export type LiveIndexLandingView =
  | { state: 'ready'; hours: number | null; repos: Record<string, number | null> }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every repository's weekly lead hours from a `trend_stats` answer; malformed throws. */
function weeklyLead(value: unknown): Map<string, number[]> {
  if (!isObject(value) || !isObject(value.repos)) throw new Error('trend_stats sent no repositories');
  const out = new Map<string, number[]>();
  for (const [repo, r] of Object.entries(value.repos)) {
    if (!REPO.test(repo) || !isObject(r) || !isObject(r.weekly)) throw new Error('trend_stats sent a malformed week');
    const hours: number[] = [];
    for (const [week, w] of Object.entries(r.weekly)) {
      if (!DAY.test(week) || !isObject(w)) throw new Error('trend_stats sent a malformed week');
      if (w.leadHours === undefined) continue;
      if (typeof w.leadHours !== 'number' || !Number.isFinite(w.leadHours) || w.leadHours < 0)
        throw new Error('trend_stats sent a malformed week');
      hours.push(w.leadHours);
    }
    out.set(repo, hours);
  }
  return out;
}

function median(hours: number[]): number | null {
  if (!hours.length) return null;
  const sorted = [...hours].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return Math.round((sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
}

/** A `trend_stats` answer's median lead hours over its weeks and repositories; null with none; malformed throws. */
export function readLandingAnswer(value: unknown): number | null {
  return median([...weeklyLead(value).values()].flat());
}

/** F-170-T31: each repository's median lead hours; null with fewer than 4 weeks of merges (it uses all repositories). */
export function landingByRepo(value: unknown): Record<string, number | null> {
  return Object.fromEntries(
    [...weeklyLead(value)].map(([repo, hours]) => [repo, hours.length >= MIN_WEEKS ? median(hours) : null]),
  );
}
