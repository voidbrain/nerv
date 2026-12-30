import type { CodingJobDeps } from './coding-job-runner.ts';
import { BranchGone, jobBranchCommits } from './coding-job.ts';
import type { JobsOnPrs } from './job-on-pr.ts';
import { proposeHeldPr } from './job-pr.ts';
import { cardMissing, endHold, heldSteps, newestRun, noPr } from './step-holds.ts';

type HoldDeps = Pick<CodingJobDeps, 'db' | 'allowlist' | 'notify' | 'proposePr'> & { onPrs: JobsOnPrs };

/**
 * B-516-T08: looks at the branch of each hold that nothing else ends: a job whose card never came (NERV stopped or
 * failed in between, or the owner reconciled it) gets its card, or its hold ends when there is no work to open; a push
 * that failed ends its hold once the branch is gone. Only the base that ran the job judges its branch, and a read of
 * Git that fails ends nothing.
 */
export async function checkJobHolds(deps: HoldDeps, now: Date): Promise<void> {
  for (const [step, hold] of heldSteps(deps.db, now)) {
    if (!cardMissing(hold, now) && !noPr(hold)) continue;
    const [repoId, stepId] = step.split(':') as [string, string];
    const repo = deps.allowlist().find((r) => r.id === repoId);
    const ran = newestRun(deps.db, hold.job);
    if (!repo || !ran || ran.state === 'running' || ran.state === 'uncertain') continue;
    try {
      if (noPr(hold)) {
        await jobBranchCommits(repo, `coding/${hold.job}`);
        continue;
      }
      // The run that passed wrote the hold at its own end; after any other run the owner decides, never a grant.
      const passed = ran.state === 'completed' && ran.started <= hold.since && hold.since <= (ran.ended ?? '');
      const opened = await proposeHeldPr({ repo, jobId: hold.job, stepId, passed }, deps);
      if (!opened) endHold(deps.db, hold.job, 'no-commit', now);
    } catch (e) {
      if (!(e instanceof BranchGone)) {
        console.error(
          `Coding job ${hold.job}: its hold was not checked: ${e instanceof Error ? e.message : String(e)}`,
        );
        continue;
      }
      endHold(deps.db, hold.job, 'branch-gone', now);
      deps.notify(
        `Coding job ${hold.job} (${repoId}): its branch coding/${hold.job} is gone, so there is no work left to open. The queues may do ${stepId} again.`,
        undefined,
        undefined,
        'info',
      );
    }
  }
}
