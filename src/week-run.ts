/** F-258-T10: what a week of the estimator leaves. Its own file, as src/may-land.ts: with this type in src/estimator.ts the build of the page took in the server and stopped. */
import type { HoursDoubt } from './hours-doubts.ts';

/** What one run did, as its program says it. */
export interface WeekRun {
  at: string;
  /** The check sum of the whole proposal, which is kept in a file. */
  digest: string;
  samples: number;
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
