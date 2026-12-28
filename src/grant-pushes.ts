/**
 * The pushes of finished coding jobs that did not get through: those a queue grant approved that a stop left without
 * their run, and (B-516-T15) those that met GitHub's request limit. Plain TypeScript; Store owns the approvals.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Ledger } from './ledger.ts';
import { limitedPushes } from './pr-limit.ts';
import { transaction } from './sqlite-transaction.ts';
import { SWEEP_SOURCE } from './sweep-pr.ts';

/** The job of a `coding.push_pr` action, by its branch. */
export const pushedJob = (args: Record<string, unknown>): string => String(args.branch ?? '').replace(/^coding\//, '');

export interface GrantPushHost {
  readonly db: DatabaseSync;
  readonly ledger: Ledger;
  /** Whether a queue grant still covers the PR of a job it started, and its queue is not stopped. */
  holds(grant: string): boolean;
  /** Writes the job's kept line, or a line of its own, with why its PR did not open. */
  settle(jobId: string, error: string): void;
  /** A fresh push approved by the queue grant: its approval's id. */
  approve(grant: string, args: Record<string, unknown>, jobId: string): string;
  run(approvalId: string, grant: string, jobId: string): void;
  /** The owner's card for the push. */
  ask(args: Record<string, unknown>, request: string): void;
}

/**
 * F-185-T34, review of #1888: at start, a push a queue grant approved whose executor never ran (the service stopped
 * in between) runs now, once, if its queue grant still holds; otherwise the owner is told once to open it from the
 * job view. Re-review: its single-use ledger grant lives 60 s, so a later start finds it expired: the old action is
 * revoked (the Spear) either way, freeing the branch for a new card, and a push that still holds runs on a fresh
 * grant-approved action with the same arguments.
 */
export function resumeGrantPushes(host: GrantPushHost): void {
  const rows = host.db
    .prepare(
      "SELECT a.id, a.source, x.id AS actionId, x.args, x.sortie_id AS sortieId FROM approvals a JOIN actions x ON x.id = a.action_id JOIN grants g ON g.action_id = x.id WHERE x.tool = 'coding.push_pr' AND a.decision = 'approve' AND a.source LIKE 'grant:%' AND g.used IS NULL AND g.revoked IS NULL",
    )
    .all() as { id: string; source: string; actionId: string; args: string; sortieId: string }[];
  for (const r of rows) {
    // B-436-T03: this process still has it in line.
    if (host.ledger.waits(r.actionId)) continue;
    const grant = r.source.slice('grant:'.length);
    const args = host.ledger.argsOf(r.actionId, r.args);
    const jobId = pushedJob(args);
    // Re-review of #1888: the queue grant's check and the new approval are one write transaction, so a Stop committed
    // by the service either lands before the check (no push) or waits until the approval is written.
    const fresh = transaction(host.db, () => {
      if (!host.holds(grant)) {
        host.settle(
          jobId,
          'Its PR under a queue grant was approved but not opened before the service stopped, and the queue was stopped or saved on another base. Open it from the job view.',
        );
        // Its single-use grant is revoked, so it is told once and never runs later.
        host.ledger.spear(r.sortieId, 'its queue grant ended before the push ran');
        return null;
      }
      // B-598: what was approved held a secret NERV did not save: what is left of it is not what was approved.
      if (host.ledger.secretLost(r.actionId)) {
        host.settle(
          jobId,
          'Its PR under a queue grant was approved but not opened before the service stopped, and its text held a secret, which NERV does not save. Open it from the job view.',
        );
        host.ledger.spear(r.sortieId, 'its hidden secret was lost in a restart');
        return null;
      }
      host.ledger.spear(r.sortieId, 'replaced after a restart by a fresh grant-approved push');
      return host.approve(grant, args, jobId);
    });
    if (fresh) host.run(fresh, grant, jobId);
  }
}

/**
 * B-516-T15: once GitHub's limit has renewed, each push that met it runs again with the same arguments: the approved
 * commit, title and text. An approval is used once, so one a queue grant gave gets a fresh one under the same grant, if
 * that still holds, in one write transaction as above. The owner's own yes covered the first push only: the owner
 * is asked again on a new card, and so when the grant no longer holds.
 */
export function retryLimitedPushes(host: GrantPushHost, now: Date): void {
  for (const r of limitedPushes(host.db, now)) {
    if (r.source === SWEEP_SOURCE) continue; // the closing sweep looks again by itself
    const jobId = pushedJob(JSON.parse(r.args) as Record<string, unknown>);
    // B-598: its text held a secret that NERV did not save, so what is left is not what was approved. Said once: with
    // the job's kept line, which goes with it.
    if (host.ledger.secretLost(r.actionId)) {
      if (host.db.prepare('SELECT 1 FROM grant_push_lines WHERE job_id = ?').get(jobId))
        host.settle(
          jobId,
          'Its PR did not open, and its text held a secret, which NERV does not save. Open it from the job view.',
        );
      continue;
    }
    const args = host.ledger.argsOf(r.actionId, r.args);
    const grant = r.source.startsWith('grant:') ? r.source.slice('grant:'.length) : null;
    const fresh = transaction(host.db, () => (grant && host.holds(grant) ? host.approve(grant, args, jobId) : null));
    if (grant && fresh) {
      host.run(fresh, grant, jobId);
      continue;
    }
    host.ask(args, `NERV asks again: Open PR for coding job ${jobId}, which GitHub's request limit stopped`);
    if (grant)
      host.settle(
        jobId,
        "Its PR did not open: GitHub's request limit was used up, and now its queue no longer covers it: a new card asks you.",
      );
  }
}
