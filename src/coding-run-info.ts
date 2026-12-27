import type { DatabaseSync } from 'node:sqlite';

/** F-216-T15: a run's repository, commit and pushed state for resolving failure places. */
export interface CodingRunInfo {
  runId: string;
  worktreeJob: string;
  repoId: string;
  head?: string;
  pushed?: boolean;
  prUrl?: string;
}

/** F-216-T15: a run's repository, commit and pushed state, by run id or newest run of a job id. */
export function codingRunInfo(db: DatabaseSync, id: string): CodingRunInfo | undefined {
  const row = db
    .prepare(
      'SELECT run_id, job_id, repo_id, head, pushed, pr_url FROM coding_runs WHERE run_id = ? OR job_id = ? ' +
        'ORDER BY CASE WHEN run_id = ? THEN 0 ELSE 1 END, started DESC, run_id DESC LIMIT 1',
    )
    .get(id, id, id) as
    | {
        run_id: string;
        job_id: string;
        repo_id: string;
        head: string | null;
        pushed: number | null;
        pr_url: string | null;
      }
    | undefined;
  return (
    row && {
      runId: row.run_id,
      worktreeJob: row.job_id,
      repoId: row.repo_id,
      ...(row.head ? { head: row.head } : {}),
      ...(row.pushed === null ? {} : { pushed: !!row.pushed }),
      ...(row.pr_url ? { prUrl: row.pr_url } : {}),
    }
  );
}
