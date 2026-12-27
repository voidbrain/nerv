export interface CodingJobPushRequest {
  worktreePath: string;
  branch: string;
  baseBranch: string;
  title: string;
  body?: string;
  remote?: string;
  /** B-467-T06: opens it as a draft: the step's record does not fit the job's result. */
  draft?: boolean;
  /** B-376: the repository's own checkout; by default the one a coding job's worktree (`<repo>.worktrees/job-<id>`) belongs to. */
  repoPath?: string;
  /** F-191-T19: the commit the owner approved (the one the card's diff describes); only this commit is pushed. */
  head: string;
  /**
   * F-191-T09: the URL of an open PR whose own branch `branch` is: the commit is pushed onto it (a fast-forward, never
   * forced, never the base or main) and no PR is opened, named or deleted. For Send to an agent on a conflict.
   */
  existingPrUrl?: string;
}

/** The arguments a `coding.push_pr` card may carry (`diffSummary` is the card's text, not the push's). */
export const PUSH_PR_ARGS = [
  ...['worktreePath', 'branch', 'baseBranch', 'title', 'body', 'draft', 'diffSummary', 'remote', 'head'],
  'existingPrUrl',
];

/**
 * The optional parts of the push request: the PR's body, the remote, a draft PR, and the open PR whose own branch it is
 * pushed onto (F-191-T09). A text given as another type is refused.
 */
export function pushFlags(
  args: Record<string, unknown>,
): Pick<CodingJobPushRequest, 'body' | 'remote' | 'draft' | 'existingPrUrl'> {
  const optional = (key: 'body' | 'remote' | 'existingPrUrl') => {
    if (args[key] === undefined) return {};
    if (typeof args[key] !== 'string') throw new Error(`${key} must be text.`);
    return { [key]: args[key] };
  };
  return {
    ...optional('body'),
    ...optional('remote'),
    ...(args.draft === true ? { draft: true } : {}),
    ...optional('existingPrUrl'),
  };
}

/**
 * F-191-T09: the open PR's URL a push onto its own branch names, or an error when the URL is not a GitHub pull request
 * or the branch is a base branch (the base, main or master): those never take a push this way.
 */
export function existingPrUrlOf(url: string, branch: string, baseBranch: string): string {
  const prUrl = url.trim();
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(prUrl))
    throw new Error('existingPrUrl must be the GitHub URL of the open pull request.');
  if (branch === baseBranch || branch === 'main' || branch === 'master')
    throw new Error(`${branch} is a base branch: nothing was pushed. Only a PR's own branch takes a push.`);
  return prUrl;
}
