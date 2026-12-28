/**
 * F-191-T08 (docs/design/F-191-T02.md, build part 4): the buttons an open PR offers in the task panel and the coding job
 * view, and the one result said beside them. Each button proposes an action through the Ledger (the owner's card); a
 * conflict offers Send to an agent instead of Land and Update, never an automatic resolution. Plain TypeScript.
 */
import type { LandingTrainView } from './landing-zone.ts';
import type { PrState } from './pr-state.ts';

export type PrButton = 'land' | 'train' | 'update' | 'rerun' | 'agent';

/** The buttons, in the order they show; none on a merged, closed, draft or fork PR. */
export function prButtons(pr: PrState): PrButton[] {
  switch (pr.status) {
    case 'merged':
    case 'closed':
    case 'draft':
    case 'fork':
      return [];
    case 'conflict':
      return pr.checks === 'failed' ? ['agent', 'rerun'] : ['agent'];
    case 'failed':
      // the gate refuses Land and Add to train while a check failed: Rerun instead
      return ['update', 'rerun'];
    default:
      return ['land', 'train', 'update'];
  }
}

export type PrWord =
  | { kind: 'approval' }
  | { kind: 'stopped'; reason: string; checks?: true }
  | { kind: 'train'; with: number[] }
  | { kind: 'landing' }
  | { kind: 'landed' }
  | { kind: 'conflict' };

/**
 * What the live region says: landed once merged; a refused action, stopped with its reason; in an open train of its
 * repository, the PRs it lands with; a card made, waiting for the approval; a failed check or a conflict; else nothing.
 */
export function prWord(
  pr: PrState | null,
  trains: readonly LandingTrainView[],
  acted: { outcome: string; reason?: string } | null,
): PrWord | null {
  if (pr?.status === 'merged') return { kind: 'landed' };
  if (acted && acted.outcome !== 'approval' && acted.outcome !== 'grant')
    return { kind: 'stopped', reason: acted.reason ?? acted.outcome };
  const train = pr && trains.find((t) => t.repo === pr.repo && !t.landed && t.members.includes(pr.pr));
  if (train && pr) {
    const others = train.members.filter((n) => n !== pr.pr);
    return others.length ? { kind: 'train', with: others } : { kind: 'landing' };
  }
  if (acted?.outcome === 'approval') return { kind: 'approval' };
  if (pr?.status === 'failed') return { kind: 'stopped', reason: pr.failed.join(', '), checks: true };
  if (pr?.status === 'conflict') return { kind: 'conflict' };
  return null;
}

/** Send to an agent: the coding job's fixed prompt, naming the PR; a merge that keeps both sides, never a rebase.
 * F-191-T27: NERV starts the job at the PR's branch and pushes its commits itself. */
export function conflictPrompt(pr: PrState): string {
  return (
    `Resolve the merge conflict of ${pr.repo}#${pr.pr}: this worktree is at its branch ${pr.headBranch}. Merge ` +
    `origin/${pr.base} into it (never rebase), keep both sides' changes, run the project's checks and commit the merge ` +
    `here. Never push: NERV asks the owner to add your commits to the PR.`
  );
}
