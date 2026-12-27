/**
 * B-632: the approval of a coding job's PR. The card names the PR and the commit the owner saw; NERV reads the PR just
 * before it sends, refuses any other commit, and the review itself names the commit (`gh pr review` cannot).
 */
import { findCodingJob, type GhRunner } from './coding-job-view.ts';
import type { ActionLine } from './late-action.ts';
import { cardTarget, gh as github, readForWrite } from './github-actions.ts';
import { inGithubTurn } from './github-turn.ts';

export async function approvePr(
  args: Record<string, unknown>,
  allowlist: readonly { id: string; localPath: string; defaultBranch: string }[],
  gh?: GhRunner,
  line?: ActionLine,
): Promise<{ jobId: string; approved: string }> {
  if (args.head === undefined)
    throw new Error('This card names no commit: it is from an older version. Nothing was sent; ask again.');
  const target = cardTarget(
    'coding.approve_pr',
    args,
    allowlist.map((r) => r.id),
  );
  const jobId = String(args.jobId);
  const location = findCodingJob(
    allowlist.filter((r) => r.id === target.repo),
    jobId,
  );
  if (!location) throw new Error(`Coding job ${jobId} has no worktree in ${target.repo} on this base.`);
  const run = async (call: string[], ms: number) => (gh ? gh(call, location.repoPath) : github(call, ms));
  return inGithubTurn(`${target.repo}#${target.pr}`, line, async (turn) => {
    const pr = await readForWrite(turn, target, location.baseBranch, run);
    if (pr.headBranch !== location.branch)
      throw new Error(`${target.repo}#${target.pr} is not the PR of job ${jobId}; nothing was sent.`);
    turn.start();
    const reviews = `repos/voidbrain/${target.repo}/pulls/${target.pr}/reviews`;
    const review = ['api', '-X', 'POST', reviews, '-f', `commit_id=${target.head}`, '-f', 'event=APPROVE'];
    await turn.gh((ms) => run(review, ms));
    return { jobId, approved: location.branch };
  });
}
