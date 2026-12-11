// F-170-T24: how long a batch takes to land, from the coordinator's `trend_stats` read tool (coordinator:F-043-T01):
// the median of every repository's weekly leadHours (median hours from a PR opened to merged). Plain TypeScript.

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type LiveIndexLandingView =
  | { state: 'ready'; hours: number | null }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A `trend_stats` answer's median lead hours over its weeks and repositories; null with none; malformed throws. */
export function readLandingAnswer(value: unknown): number | null {
  if (!isObject(value) || !isObject(value.repos)) throw new Error('trend_stats sent no repositories');
  const hours: number[] = [];
  for (const [repo, r] of Object.entries(value.repos)) {
    if (!REPO.test(repo) || !isObject(r) || !isObject(r.weekly)) throw new Error('trend_stats sent a malformed week');
    for (const [week, w] of Object.entries(r.weekly)) {
      if (!DAY.test(week) || !isObject(w)) throw new Error('trend_stats sent a malformed week');
      if (w.leadHours === undefined) continue;
      if (typeof w.leadHours !== 'number' || !Number.isFinite(w.leadHours) || w.leadHours < 0)
        throw new Error('trend_stats sent a malformed week');
      hours.push(w.leadHours);
    }
  }
  if (!hours.length) return null;
  hours.sort((a, b) => a - b);
  const mid = hours.length >> 1;
  const median = hours.length % 2 ? hours[mid]! : (hours[mid - 1]! + hours[mid]!) / 2;
  return Math.round(median * 10) / 10;
}
