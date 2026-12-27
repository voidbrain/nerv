import { codingJobWorktree, findCodingJob } from './coding-job-view.ts';
import type { CodingRunInfo } from './coding-run-info.ts';
import { resolveFailureLinks, type ResolvedFailurePlaces } from './failure-links.ts';

export interface PlacesOptions {
  /** The Files window can open a file for whoever asks. */
  filesReady: boolean;
  filePlaces?: readonly string[];
}

/** F-216-T15: where a job's failure places lead, from its worktree or, once that is gone, from its kept branch. */
export async function jobFailurePlaces(
  repos: readonly { id: string; localPath: string; defaultBranch: string }[],
  run: CodingRunInfo | null,
  jobId: string,
  paths: readonly string[],
  options: PlacesOptions,
): Promise<ResolvedFailurePlaces | undefined> {
  const runRepo = run ? repos.find((r) => r.id === run.repoId) : undefined;
  // A recorded run belongs to run.repoId: never link another project's worktree for the same job id.
  const loc = findCodingJob(run ? (runRepo ? [runRepo] : []) : repos, run?.worktreeJob ?? jobId);
  if (loc) {
    const repo = runRepo ?? repos.find((r) => r.localPath === loc.repoPath);
    return resolveFailureLinks(
      {
        repoId: repo?.id ?? run?.repoId ?? '',
        repoPath: loc.repoPath,
        worktreeJob: loc.jobId,
        worktreePath: loc.worktreePath,
        worktreeExists: true,
        branch: loc.branch,
        baseBranch: loc.baseBranch,
        ...(run?.head ? { runHead: run.head } : {}),
        ...(run?.pushed !== undefined ? { pushed: run.pushed } : {}),
        ...(run?.prUrl ? { prUrl: run.prUrl } : {}),
        filesReady: options.filesReady,
        ...(options.filePlaces ? { filePlaces: options.filePlaces } : {}),
      },
      paths,
    );
  }
  if (!run || !runRepo) return undefined;
  return resolveFailureLinks(
    {
      repoId: runRepo.id,
      repoPath: runRepo.localPath,
      worktreeJob: run.worktreeJob,
      worktreePath: codingJobWorktree(runRepo.localPath, run.worktreeJob),
      worktreeExists: false,
      branch: `coding/${run.worktreeJob}`,
      baseBranch: runRepo.defaultBranch,
      ...(run.head ? { runHead: run.head } : {}),
      ...(run.pushed !== undefined ? { pushed: run.pushed } : {}),
      ...(run.prUrl ? { prUrl: run.prUrl } : {}),
      filesReady: false,
    },
    paths,
  );
}
