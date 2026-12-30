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
  }[];
}

/** What the run could not read or finish, in words; null when it did all. The run is then not done, whatever else it did. */
export function notRead(run: WeekRun): string | null {
  if (!run.index)
    return 'It waits for the restart of the live index: the running one does not send the hours before yet.';
  const [first] = run.projects.filter((p) => p.doubt === 'failed');
  return first ? `Not finished in ${first.project}: ${first.why ?? 'no reason given'}` : null;
}
