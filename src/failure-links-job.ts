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
  const loc = findCodingJob(repos, run?.worktreeJob ?? jobId);
  if (loc) {
    const repo = repos.find((r) => r.localPath === loc.repoPath);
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
  if (!run) return undefined;
  const repo = repos.find((r) => r.id === run.repoId);
  if (!repo) return undefined;
  return resolveFailureLinks(
    {
      repoId: repo.id,
      repoPath: repo.localPath,
      worktreeJob: run.worktreeJob,
      worktreePath: codingJobWorktree(repo.localPath, run.worktreeJob),
      worktreeExists: false,
      branch: `coding/${run.worktreeJob}`,
      baseBranch: repo.defaultBranch,
      ...(run.head ? { runHead: run.head } : {}),
      ...(run.pushed !== undefined ? { pushed: run.pushed } : {}),
      ...(run.prUrl ? { prUrl: run.prUrl } : {}),
      filesReady: false,
    },
    paths,
  );
}
