import { execFileSync } from 'node:child_process';
import { gitCommandEnv, repositoryGitEnv } from './coding-job-git-env.ts';
import { neutralText } from './neutral-words.ts';
import { runRemoteGitSync } from './remote-git.ts';
import { toolDirs } from './tool-path.ts';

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
  /** F-191-T27: that PR's branch, when the commit is on a job's own branch here (`branch`); by default `branch`. */
  prBranch?: string;
}

/** The arguments a `coding.push_pr` card may carry (`diffSummary` is the card's text, not the push's). */
export const PUSH_PR_ARGS = [
  ...['worktreePath', 'branch', 'baseBranch', 'title', 'body', 'draft', 'diffSummary', 'remote', 'head'],
  'existingPrUrl',
  'prBranch',
];

/**
 * The optional parts of the push request: the PR's body, the remote, a draft PR, and the open PR whose own branch it is
 * pushed onto (F-191-T09). A text given as another type is refused.
 */
export function pushFlags(
  args: Record<string, unknown>,
): Pick<CodingJobPushRequest, 'body' | 'remote' | 'draft' | 'existingPrUrl' | 'prBranch'> {
  refuseTelling(args);
  const optional = (key: 'body' | 'remote' | 'existingPrUrl' | 'prBranch') => {
    if (args[key] === undefined) return {};
    if (typeof args[key] !== 'string') throw new Error(`${key} must be text.`);
    return { [key]: args[key] };
  };
  if (args.prBranch !== undefined && args.existingPrUrl === undefined)
    throw new Error('prBranch needs the pull request it is the branch of (existingPrUrl).');
  return {
    ...optional('body'),
    ...optional('remote'),
    ...(args.draft === true ? { draft: true } : {}),
    ...optional('existingPrUrl'),
    ...optional('prBranch'),
  };
}

/**
 * F-256-T13: a repair of the project keepers may close a weakness: its title, its text, its commits and what it adds to
 * the records are read by anyone, so none of them may say so. A push that would is refused with that reason.
 */
function refuseTelling(args: Record<string, unknown>): void {
  const text = (key: string) => (typeof args[key] === 'string' ? args[key] : '');
  if (!/^coding\/k-\d+-t\d+-/i.test(text('branch'))) return;
  const git = (...rest: string[]) =>
    execFileSync('git', rest, {
      cwd: text('worktreePath'),
      encoding: 'utf8',
      env: repositoryGitEnv(text('worktreePath')),
      maxBuffer: 16 * 1024 * 1024,
    });
  const range = `origin/${text('baseBranch')}..${text('head')}`;
  const added = git('diff', '--unified=0', range.replace('..', '...'), '--', 'docs')
    .split('\n')
    .filter((l) => l.startsWith('+'));
  const said = [text('branch'), text('title'), text('body'), git('log', '--format=%B', range), ...added];
  if (!said.every(neutralText))
    throw new Error(
      'Nothing was pushed: this repair says in public that something is unsafe. Write only what changes.',
    );
}

/**
 * F-191-T09: the open PR's URL a push onto its own branch names, or an error when the URL is not a GitHub pull request
 * or the branch is a base branch (the base, main or master): those never take a push this way.
 */
export function existingPrUrlOf(url: string, branch: string, baseBranch: string): string {
  const prUrl = url.trim();
  if (!/^https:\/\/github\.com\/voidbrain\/[\w.-]+\/pull\/[1-9]\d*$/.test(prUrl))
    throw new Error('existingPrUrl must be the GitHub URL of an open pull request of voidbrain.');
  if (branch === baseBranch || branch === 'main' || branch === 'master')
    throw new Error(`${branch} is a base branch: nothing was pushed. Only a PR's own branch takes a push.`);
  return prUrl;
}

/** `gh pr view` of a PR's URL, as JSON text; the push waits for it at most this long. */
const PR_READ_TIMEOUT_MS = 20_000;
export type ExistingPrReader = (prUrl: string, repoPath: string) => string;
export const readExistingPr: ExistingPrReader = (prUrl, repoPath) =>
  execFileSync(
    'gh',
    [
      ...['pr', 'view', prUrl, '--json'],
      'url,state,isDraft,isCrossRepository,headRefName,headRefOid,baseRefName,headRepositoryOwner',
    ],
    {
      cwd: repoPath,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: repositoryGitEnv(repoPath, gitCommandEnv(process.env, toolDirs())),
      timeout: PR_READ_TIMEOUT_MS,
    },
  );

/**
 * F-191-T09: asks GitHub, just before the push, whether `branch` is the open PR's own branch: the card's URL is only
 * what was asked for. The PR is open, no draft (F-192-T04: but a job's own, which is one until it is approved) and not from a fork, goes from `branch` to the card's base, and `remote`
 * has that branch at the PR's head, so it is the PR's repository; the repository's default branch takes no push,
 * whatever its name. Without an answer nothing is pushed.
 */
export function refuseOtherBranch(
  pr: { prUrl: string; branch: string; baseBranch: string; remote: string; repoPath: string; head: string },
  read: ExistingPrReader = readExistingPr,
): void {
  const { prUrl, branch, baseBranch, remote, repoPath, head } = pr;
  const refuse = (why: string): never => {
    throw new Error(`${prUrl} ${why}: nothing was pushed.`);
  };
  // The remote comes from the card too: a name only, so git never reads it as an option, a command (ext::) or a URL.
  if (!/^\w[\w.-]*$/.test(remote)) refuse('needs the name of a remote');
  let v: Record<string, unknown>;
  let refs: string;
  try {
    v = JSON.parse(read(prUrl, repoPath)) as Record<string, unknown>;
    refs = runRemoteGitSync(['ls-remote', '--symref', '--', remote, 'HEAD', `refs/heads/${branch}`], {
      cwd: repoPath,
      env: repositoryGitEnv(repoPath),
      timeoutMs: PR_READ_TIMEOUT_MS,
      encoding: 'utf8',
    });
  } catch (e) {
    return refuse(`could not be checked (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
  }
  const owner = (v.headRepositoryOwner as { login?: unknown } | null)?.login;
  if (v.url !== prUrl) refuse('is not the pull request GitHub answered with');
  if (v.state !== 'OPEN') refuse('is not open');
  if (v.isDraft !== false && !(v.isDraft === true && branch.startsWith('coding/'))) refuse('is a draft');
  if (v.isCrossRepository !== false || owner !== prUrl.split('/')[3]) refuse("is not from the repository's own branch");
  if (v.headRefName !== branch) refuse(`is not the pull request of ${branch}`);
  if (v.baseRefName !== baseBranch) refuse(`does not go to ${baseBranch}`);
  const defaultBranch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(refs)?.[1];
  if (!defaultBranch || branch === defaultBranch) refuse(`cannot take a push: ${branch} may be the default branch`);
  const there = refs.split('\n').find((l) => l.endsWith(`\trefs/heads/${branch}`));
  if (!there || there.split('\t')[0] !== v.headRefOid) refuse(`has another head than ${branch} on ${remote}`);
  // F-191-T27: said before git refuses it, in words the owner can use; a commit this repository lacks is a newer one.
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', String(v.headRefOid), head], {
      cwd: repoPath,
      stdio: 'ignore',
      env: repositoryGitEnv(repoPath),
    });
  } catch {
    refuse('has commits that the approved one does not contain, and a git push here never forces');
  }
}
