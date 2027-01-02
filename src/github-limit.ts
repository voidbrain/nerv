/**
 * B-516-T16: how much is left of GitHub's hourly GraphQL limit, which NERV, its queues and every agent on this Mac share.
 * It is read from the headers of GitHub's own answers: `gh api rate_limit` was seen to say that all was left when nothing
 * was. NERV's background readers wait while less than the reserve is left, so that opening a job's PR and landing have
 * room; those two never ask here. Plain TypeScript.
 */
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';

/** What is left for a job's PR and for landing: background readers stop below it. */
export const RESERVE = 1000;
/** What was read is taken as still true for this long; others spend meanwhile. */
const FRESH_MS = 2 * 60_000;
/** A refusal holds the background readers for at least this long. */
const HELD_MS = 10 * 60_000;

export interface LimitLeft {
  remaining: number;
  /** When the limit renews, in ms. */
  resetAt: number;
}

/** What an answer of `gh api graphql -i` says is left; null without the headers, or for another limit than GraphQL's. */
export function limitOf(answer: string): LimitLeft | null {
  const head = answer.split(/\r?\n\r?\n/, 1)[0]!;
  const header = (name: string) => new RegExp(`^x-ratelimit-${name}: *(\\S+)`, 'im').exec(head)?.[1];
  const [remaining, reset] = [Number(header('remaining') ?? NaN), Number(header('reset') ?? NaN)];
  if (!Number.isFinite(remaining) || !Number.isFinite(reset)) return null;
  return (header('resource') ?? 'graphql') === 'graphql' ? { remaining, resetAt: reset * 1000 } : null;
}

/** gh failed because GitHub's hourly limit is used up. */
export function refusedForLimit(e: unknown): boolean {
  const { stderr, message } = (e ?? {}) as { stderr?: unknown; message?: unknown };
  return /rate limit/i.test(String(stderr || message));
}

export class GithubLimit {
  private readonly gh: GhRun;
  private readonly now: () => number;
  /**
   * What is left, by when it renews. GitHub was seen (2026-12-28) to answer one account from two counts in turn, each with
   * its own renewal: the lower one decides, since the next question may meet it.
   */
  private readonly counts = new Map<number, number>();
  private asked = -Infinity;
  private refused = -Infinity;
  /** What is left was asked since the last refusal. */
  private answered = false;
  private asking: Promise<void> | null = null;

  // ghLaterAs called late, not at load: its module may be the one that loads this one, and then has not set it yet.
  constructor(gh: GhRun = (...args) => ghLaterAs('limit check')(...args), now: () => number = Date.now) {
    this.gh = gh;
    this.now = now;
  }

  /** Takes what any answer says of the limit. */
  note(answer: string): void {
    const left = limitOf(answer);
    if (!left) return;
    this.asked = this.now();
    this.counts.set(left.resetAt, left.remaining);
  }

  /** The limit while less than the reserve is left, for Health; null when there is room or nothing is known. */
  short(): LimitLeft | null {
    for (const resetAt of this.counts.keys()) if (resetAt <= this.now()) this.counts.delete(resetAt);
    const [low] = [...this.counts].sort(([, a], [, b]) => a - b);
    return low && low[1] < RESERVE ? { remaining: low[1], resetAt: low[0] } : null;
  }

  /**
   * Whether a background reader may ask now. A smallest question (one point) finds out, for all readers at a time; once
   * short, none is asked until the limit renews. A GitHub that does not say holds nobody: the read then tells.
   */
  async spare(): Promise<boolean> {
    const held = this.now() - this.refused < HELD_MS;
    if (!this.short() && !(held ? this.answered : this.counts.size > 0 && this.now() - this.asked < FRESH_MS))
      await (this.asking ??= this.gh(['api', 'graphql', '-i', '-f', 'query={rateLimit{remaining}}'])
        .catch((e: { stdout?: unknown }) => String(e.stdout ?? '')) // gh fails on a refusal, and still prints the answer
        .then((answer) => this.note(answer))
        .finally(() => {
          this.asking = null;
          this.answered = true;
        }));
    return !held && !this.short();
  }

  /** When GitHub answers again, in ms, after a refusal; null when it does not say. */
  async renews(): Promise<number | null> {
    await this.spare();
    return this.short()?.resetAt ?? null;
  }

  /** GitHub refused a read for the limit. */
  refuse(): void {
    this.refused = this.now();
    this.answered = false;
  }

  /**
   * gh for a background reader: a refusal for the limit is heard. It has no headers, so what is left is asked next; and
   * it holds the readers for a while even when that answer, from GitHub's other count, shows room.
   */
  heard(gh: GhRun): GhRun {
    return async (args) => {
      try {
        return await gh(args);
      } catch (e) {
        // REST has a limit of its own, and gh reads workflow runs from it too.
        const rest = args[0] === 'run' || (args[0] === 'api' && args[1] !== 'graphql');
        if (!rest && refusedForLimit(e)) this.refuse();
        throw e;
      }
    };
  }
}

/** The one of this process: what a job's push meets in its own worker is not known here, and is asked for. */
export const githubLimit = new GithubLimit();
