import type { DatabaseSync } from 'node:sqlite';
import type { WorkGraphNode } from './live-index.ts';
import type { QueueCause } from './queue-idle.ts';
import { shippedSteps } from './queues.ts';
import { cardMissing, endHold, heldSteps, noPr, type StepHold } from './step-holds.ts';
import { TakenUnread, type BranchPr, type TakenSteps } from './step-taken.ts';

/** How often a hold with no PR is looked at. */
const NO_PR_EVERY_MS = 10 * 60_000;
/** A repository whose PRs could not be read is asked again after this long. */
const UNREAD_REST_MS = 5 * 60_000;

/** B-516-T08: what the queues need to know of finished work (docs/design/B-516-T08.md). */
export interface QueueHoldsDeps {
  db: DatabaseSync;
  /** The nervous RPC `queue.checkHolds`. */
  checkHolds?(): Promise<unknown>;
  /** The PR of a job's branch; null when there is none, rejects when GitHub cannot be read. */
  branchPr?(repo: string, branch: string): Promise<BranchPr | null>;
  taken?(repo: string): Promise<TakenSteps>;
}

const WORDS = {
  en: {
    cardWait: (step: string, job: string) => `${step} is done in ${job}, whose Open PR card waits for you`,
    openingWait: (step: string, job: string) => `${step} is done in ${job}, and its approved PR is not open yet`,
    endingWait: (step: string, job: string) => `${step} is done in ${job}, which is still finishing`,
    failedPrWait: (step: string) => `${step} is done, but its PR did not open`,
    unopenedWait: (step: string) => `${step}: its job ran again, and NERV opened no PR for that run`,
    otherBaseWait: (step: string) => `${step} is done, and its work is on the base that ran the job`,
    openedWait: (step: string, pr?: number) => `${step} is done and its PR${pr ? ` #${pr}` : ''} was opened`,
  },
  it: {
    cardWait: (step: string, job: string) => `${step} è fatto in ${job}: la carta per aprire la sua PR ti aspetta`,
    openingWait: (step: string, job: string) => `${step} è fatto in ${job}: la sua PR è approvata ma non ancora aperta`,
    endingWait: (step: string, job: string) => `${step} è fatto in ${job}, che sta ancora finendo`,
    failedPrWait: (step: string) => `${step} è fatto, ma la sua PR non si è aperta`,
    unopenedWait: (step: string) => `${step}: il suo job è ripartito, e NERV non ha aperto una PR per quell'esecuzione`,
    otherBaseWait: (step: string) => `${step} è fatto, e il lavoro è sulla base che ha eseguito il job`,
    openedWait: (step: string, pr?: number) => `${step} è fatto e la sua PR${pr ? ` #${pr}` : ''} è stata aperta`,
  },
};

/** Why a held step waits, in the queue's line. */
export function holdWait(
  language: 'en' | 'it',
  step: string,
  hold: Omit<StepHold, 'since'>,
): { wait: string; cause: QueueCause } {
  const w = WORDS[language];
  if (hold.away) return { wait: w.otherBaseWait(step), cause: 'other-base' };
  switch (hold.state) {
    case 'ending':
      return { wait: w.endingWait(step, hold.job), cause: 'job-ending' };
    case 'card':
      return { wait: w.cardWait(step, hold.job), cause: 'card' };
    case 'opening':
      return { wait: w.openingWait(step, hold.job), cause: 'in-pr' };
    case 'failed':
      return { wait: w.failedPrWait(step), cause: 'pr-failed' };
    case 'unopened':
      return { wait: w.unopenedWait(step), cause: 'pr-unopened' };
    case 'open':
      return { wait: w.openedWait(step, hold.pr), cause: 'in-pr' };
  }
}

/** B-516-T08: the steps the queues leave alone because finished work waits for its PR. */
export class QueueHolds {
  /** When GitHub last answered for a hold with no PR, by its job and start. */
  private readonly prRead = new Map<string, number>();
  /** When GitHub last failed for the holds of a repository. */
  private readonly prUnread = new Map<string, number>();
  /** When it last failed for a hold: the next try starts at another one. */
  private readonly prFailed = new Map<string, number>();
  private readonly deps: QueueHoldsDeps;

  constructor(deps: QueueHoldsDeps) {
    this.deps = deps;
  }

  /**
   * The steps finished work holds. A job that ended moments ago is left to `queue.startStep`: the nervous
   * process writes the job's card, so it refuses the step and by its answer the card is there.
   */
  steps(now: Date): Map<string, StepHold> {
    const held = [...heldSteps(this.deps.db, now)];
    return new Map(held.filter(([, h]) => h.state !== 'ending' || cardMissing(h, now)));
  }

  /**
   * What ends the holds no card ends. The nervous process looks at a missing card now; a hold
   * with no PR is looked at at once and then every ten minutes, its branch there and its PR here. A read that fails ends nothing.
   */
  async check(now: Date, graph: () => Promise<readonly WorkGraphNode[] | null>): Promise<void> {
    const { db } = this.deps;
    const holds = [...heldSteps(db, now)];
    if (!holds.length) return;
    const read = (h: StepHold) => `${h.job} ${h.since}`;
    const repoOf = (step: string) => step.slice(0, step.indexOf(':'));
    const rests = (step: string) => now.getTime() - (this.prUnread.get(repoOf(step)) ?? 0) < UNREAD_REST_MS;
    const due = ([step, h]: [string, StepHold]) =>
      noPr(h) && !rests(step) && now.getTime() - (this.prRead.get(read(h)) ?? 0) >= NO_PR_EVERY_MS;
    if (holds.some((held) => (cardMissing(held[1], now) && !held[1].away) || due(held)))
      await this.deps.checkHolds?.().catch(() => console.error('The held steps could not be checked.'));
    const pushed = holds.filter(([, h]) => h.state === 'open' || noPr(h));
    if (!pushed.length) return;
    const failedAt = ([, h]: [string, StepHold]) => this.prFailed.get(read(h)) ?? 0;
    pushed.sort((a, b) => failedAt(a) - failedAt(b));
    const done = new Set(((await graph()) ?? []).filter((n) => n.state === 'done').map((n) => n.id));
    // Each read may wait 10 s and the queues wait with it: when GitHub does not answer, the pass asks no more.
    let silent = false;
    for (const [step, h] of pushed) {
      if (done.has(step)) endHold(db, h.job, 'done', now);
      else if (!silent && !rests(step) && (h.state === 'open' || due([step, h])))
        try {
          const end = await this.prOf(step, h);
          this.prRead.set(read(h), now.getTime());
          if (end) endHold(db, h.job, end, now);
        } catch (e) {
          // It answered, with more open PRs than NERV reads: no failure, and this hold is asked again in its own time.
          if (e instanceof TakenUnread && e.cut) this.prRead.set(read(h), now.getTime());
          else {
            this.prUnread.set(repoOf(step), now.getTime());
            this.prFailed.set(read(h), now.getTime());
            silent = true;
          }
        }
    }
  }

  /** What GitHub says of a held step's PR: from there on GitHub holds the step, or a closed PR frees it. */
  private async prOf(step: string, hold: StepHold): Promise<'pr' | 'pr-closed' | null> {
    const repo = step.slice(0, step.indexOf(':'));
    const own = await this.deps.branchPr?.(repo, `coding/${hold.job}`);
    // A PR closed or merged before the hold carried the work of a run before, not this one's.
    if (own && !(own.closed && Date.parse(own.closed) < Date.parse(hold.since)))
      return own.state === 'closed' ? 'pr-closed' : 'pr';
    // A push is refused while another PR has the step (B-516-T02).
    const taken = noPr(hold) ? await this.deps.taken?.(repo) : undefined;
    return taken && shippedSteps([step], taken.prs).has(step) ? 'pr' : null;
  }
}
