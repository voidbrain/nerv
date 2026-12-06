// F-149-T06: merged PRs over time on the Summary, from the coordinator's `work_stats` read tool (coordinator:F-029-T01):
// per project, merged PRs per week (the Monday, UTC). Plain TypeScript, no framework.

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface MergedWeeks {
  /** The Mondays with a merge in any project, oldest first. */
  weeks: string[];
  /** Each project with a merge, by ID, one value per entry of `weeks`. */
  repos: { repo: string; values: number[] }[];
}

export type LiveIndexMergedView =
  | ({ state: 'ready' } & MergedWeeks)
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A `work_stats` answer's `merged` part read in its contract shape; a malformed one throws. */
export function readMergedAnswer(value: unknown): MergedWeeks {
  if (!isObject(value) || !isObject(value.merged)) throw new Error('work_stats sent no merged PRs');
  const perRepo = new Map<string, Map<string, number>>();
  for (const [repo, m] of Object.entries(value.merged)) {
    if (!REPO.test(repo) || !isObject(m) || !isObject(m.weekly))
      throw new Error('work_stats sent malformed merged PRs');
    const weeks = new Map<string, number>();
    for (const [week, n] of Object.entries(m.weekly)) {
      if (!DAY.test(week) || !Number.isInteger(n) || (n as number) < 0)
        throw new Error('work_stats sent malformed merged PRs');
      if (n) weeks.set(week, n as number);
    }
    if (weeks.size) perRepo.set(repo, weeks);
  }
  const weeks = [...new Set([...perRepo.values()].flatMap((w) => [...w.keys()]))].sort();
  return {
    weeks,
    repos: [...perRepo]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([repo, w]) => ({ repo, values: weeks.map((week) => w.get(week) ?? 0) })),
  };
}
