/** F-258-T10: what a week of the estimator leaves. Its own file, as src/may-land.ts: with this type in src/estimator.ts the build of the page took in the server and stopped. */
import type { HoursDoubt } from './hours-doubts.ts';

/** What one run did, as its program says it. */
export interface WeekRun {
  at: string;
  /** The check sum of the whole proposal, which is kept in a file. */
  digest: string;
  samples: number;
  /** Whether the live index in service sends the hours before a recount; until its restart it does not. */
  index: boolean;
  /** The commit of each project it was made from. */
  commits: Record<string, string>;
  projects: {
    project: string;
    /** The hours left, and with the new ones. */
    before: number;
    after: number;
    /** Steps with other hours than now, and those with too few closed steps like them. */
    changed: number;
    few: number;
    doubt: HoursDoubt | null;
    why: string | null;
    pr: number | null;
    /** Steps left as they are because somebody is on them. */
    taken: number;
    /** Rises left out because they wait for the owner, each with its hours before and after; runs kept before F-258-T11 have none. */
    waiting?: { id: string; from: number; to: number }[];
  }[];
  /** The projects not finished yet, one whose pull request was just opened among them: none, unless the run was cut off. */
  todo: string[];
  /** When the live index last brought each project's clone up to date; null when it does not say. */
  fetched: Record<string, string | null>;
}

const HOUR = 3_600_000;
/** The live index fetches every few minutes: a clone a day old was made from without the network. */
const OLD_HOURS = 24;
const hours = (run: WeekRun, at: string) => Math.max(0, Math.ceil((Date.parse(run.at) - Date.parse(at)) / HOUR));

/** How old the oldest clone was; null when one has no time. */
export function oldestHours(run: WeekRun): number | null {
  const ages = Object.values(run.fetched).map((at) => (at === null ? null : hours(run, at)));
  return !ages.length || ages.includes(null) ? null : Math.max(...(ages as number[]));
}

/** Why the run as a whole is not in order, whatever each project says; null when it is. */
export function notWhole(run: WeekRun): string | null {
  if (!run.index)
    return 'It waits for the restart of the live index: the running one does not send the hours before yet.';
  if (run.todo.length) return `It was cut off; not done: ${run.todo.join(', ')}`;
  for (const [project, at] of Object.entries(run.fetched)) {
    if (at === null) return `Nobody knows how old the copy of ${project} in the live index is`;
    const age = hours(run, at);
    if (age > OLD_HOURS) return `The copy of ${project} in the live index is ${age} h old`;
  }
  return null;
}

/** What the run could not read or finish, in words; null when it did all. The run is then not done, whatever else it did. */
export function notRead(run: WeekRun): string | null {
  const [first] = run.projects.filter((p) => p.doubt === 'failed');
  return run.index && !run.todo.length && first
    ? `Not finished in ${first.project}: ${first.why ?? 'no reason given'}`
    : notWhole(run);
}
