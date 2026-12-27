/**
 * F-174-T16: the ledger's side of the Git window. Each change is an owner action (`git.commit`, `git.push`, …): the
 * signed-in owner's click is the approval, as for a terminal (src/terminal-ledger.ts), and the owner's rules may refuse
 * it before git starts. Kept: the project, the branch, the device and how it ended; never a file's name, a message or
 * what git said.
 */
import type { GitAction } from './git-view.ts';
import type { Ledger } from './ledger.ts';
import { OWNER_SOURCE } from './store.ts';

/** `settings`: the owner's answer about a repository's shared settings (src/git-settings.ts). */
type GitLedgerAction = GitAction | 'settings';

export interface GitUse {
  action: GitLedgerAction;
  label: string;
  device: string;
  /** The new branch, or the one switched to. */
  branch?: string;
  /** How many files a commit takes. */
  files?: number;
  /** Which settings stay. */
  answer?: 'keep' | 'restore';
}
export interface GitUseStarted {
  sortieId: string;
  actionId: string;
}
export interface GitUseEnd extends GitUseStarted {
  action: GitLedgerAction;
  /** Where the branch stands afterwards. */
  commit?: string;
  /** Why it was not done, as one word (`GitRefused.code`). */
  refused?: string;
}

/** Puts the change through the gate and uses its grant; throws when the owner's rules refuse it. */
export function recordGitStart(ledger: Ledger, { action, ...args }: GitUse): GitUseStarted {
  const sortieId = ledger.openSortie(OWNER_SOURCE, `Git: ${action} · ${args.label}`.slice(0, 200), 'trusted');
  const tool = `git.${action}`;
  try {
    const { actionId, ballot, approvalId, grantId } = ledger.propose(sortieId, { tool, args, stage: 'production' });
    const grant = approvalId ? ledger.decide(approvalId, 'approve', 'owner-click').grantId : grantId;
    if (ballot.outcome === 'reject' || !grant) throw new Error(`Refused: ${ballot.reason}`);
    ledger.authorize(grant, tool, args);
    return { sortieId, actionId };
  } catch (e) {
    ledger.close(sortieId, 'failed');
    throw e;
  }
}

export function recordGitEnd(ledger: Ledger, { sortieId, actionId, action, commit, refused }: GitUseEnd): void {
  const outcome = refused ? { error: refused } : { result: commit ? { commit } : {} };
  ledger.finished(sortieId, actionId, `git.${action}`, outcome);
  ledger.close(sortieId, refused ? 'failed' : 'done');
}
