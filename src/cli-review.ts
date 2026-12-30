import type { PrReviews } from './pr-reviews.ts';
import { reviewLine, reviewText } from './review-words.ts';

const USAGE = 'Usage: review list | review show REPO#N | review again REPO#N';

/** F-192-T04: `nerv review`. It reads, and asks again for a review that failed; no word of it approves anything. */
export function reviewCommand(args: readonly string[], open: () => PrReviews, now = new Date()): string {
  const [sub, target, ...rest] = args;
  if (sub === 'list' && target === undefined)
    return (
      open()
        .newest()
        .filter((r) => r.state !== 'gone')
        .map((r) => reviewLine(r, now))
        .join('\n') || 'No reviews yet.'
    );
  const pr = /^([a-z0-9][a-z0-9-]*)#([1-9]\d*)$/.exec(target ?? '');
  if (!pr || rest.length || (sub !== 'show' && sub !== 'again')) throw new Error(USAGE);
  const reviews = open();
  const [repo, n] = [pr[1]!, Number(pr[2])];
  if (sub === 'show') return reviewText(reviews.of(repo, n), now) || `NERV has no review of ${target}.`;
  if (reviews.again(repo, n, now)) return `The review of ${target} is asked for again.`;
  throw new Error(`No review of ${target} has failed: nothing is asked for again.`);
}
