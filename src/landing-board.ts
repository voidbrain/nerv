/**
 * F-238-T04: the landing board (approved drawing docs/design/river-v2/matrix-1440.png): one lander per
 * repository with a lander or a train, with the PRs it waits on and why, the queues its PRs came from, and its trains
 * in flight or why there is none. From what the
 * Landing zone reads (src/landing-zone.ts) and the queue store's batches. No Node import: the River uses it.
 */
import { prStateText, type PrStateWords } from './batch-landing.ts';
import type { LandingTrainView, LandingZoneView } from './landing-zone.ts';

export interface BoardLander {
  repo: string;
  /** The numbers of the queues whose steps opened its PRs. */
  queues: number[];
  /** The same, for each PR it holds or carries. */
  queuesOf: Map<number, number[]>;
  waiting: {
    number: number;
    title: string | null;
    why: string;
    state: 'waiting' | 'running' | 'failed' | 'sent-back';
  }[];
  /** Its trains in flight, the one nearest landing first. */
  trains: LandingTrainView[];
  /** Why no train is in flight, said while `trains` is empty. */
  noTrainReason: string;
}

/** `rvLbNoTrainChecks` with {n}, "one|many". */
export interface BoardWords extends PrStateWords {
  rvPrWaitsTrain: string;
  rvPrReview: string;
  rvPrApproved: string;
  rvPrOutdated: string;
  rvPrChanges: string;
  rvPrUnread: string;
  rvLbNoTrainChecks: string;
  rvLbNoTrainNext: string;
  rvLbNoLander: string;
  rvLbNoTrainNone: string;
}

/** The statuses that keep a PR from landing; one this page does not know is not a failure. */
const BROKEN: ReadonlySet<string> = new Set(['failed', 'conflict', 'closed', 'fork']);

const REVIEWED = { needed: 'rvPrReview', approved: 'rvPrApproved', outdated: 'rvPrOutdated' } as const;

const distinct = (queues: number[]) => [...new Set(queues)].sort((a, b) => a - b);

type StepPrs = readonly { queue: number; steps: readonly { step: string; pr?: number | null }[] }[];

/** The numbers of the queues whose steps opened these PRs of a repository. */
export const prQueues = (batches: StepPrs, repo: string, prs: readonly number[]): number[] =>
  distinct(
    batches
      .filter((b) => b.steps.some((s) => s.pr != null && prs.includes(s.pr) && s.step.split(':')[0] === repo))
      .map((b) => b.queue),
  );

export function landingBoard(
  view: Extract<LandingZoneView, { state: 'ready' }>,
  batches: StepPrs,
  words: BoardWords,
): BoardLander[] {
  const read = new Map(view.prs.map((p) => [`${p.repo}#${p.number}`, p]));
  // A train in flight always has its lander, and NERV's own landing waits for one: their repositories have a card too.
  const held = new Map((view.landers ?? []).map((l) => [l.repo, new Set(l.prs)]));
  const running = new Set(held.keys());
  // F-241-T08: a PR sent back is on its repository's card though the lander does not hold it; it draws no card alone.
  const back = (repo: string) => view.prs.filter((p) => p.repo === repo && p.sentBack).map((p) => p.number);
  for (const x of view.trains) {
    if (x.landed) continue;
    const prs = held.get(x.repo) ?? new Set<number>();
    for (const n of x.number === null ? x.members : []) prs.add(n);
    held.set(x.repo, prs);
  }
  return [...held].map(([repo, all]) => {
    const prs = [...new Set([...all, ...back(repo)])];
    // The lander's own row of the Landing zone (no train PR yet) names its waiting PRs.
    const titles = new Map(view.trains.flatMap((x) => (x.repo === repo ? x.prs.map((p) => [p.number, p.title]) : [])));
    const trains = view.trains
      .filter((x) => x.repo === repo && !x.landed && x.number !== null)
      .sort((a, b) => a.number! - b.number!);
    const carried = new Set(trains.flatMap((x) => x.members));
    // The lander's lock keeps the list it started with: a PR merged since waits on nothing.
    const waits = prs.filter((n) => !carried.has(n) && read.get(`${repo}#${n}`)?.status !== 'merged');
    const queuesOf = new Map(
      [...new Set([...prs, ...carried])].sort((a, b) => a - b).map((n) => [n, prQueues(batches, repo, [n])]),
    );
    const checks = waits.filter((n) => {
      const p = read.get(`${repo}#${n}`);
      return p?.status === 'pending' && !p.sentBack;
    }).length;
    const ready = waits.some((n) => {
      const p = read.get(`${repo}#${n}`);
      return p?.status === 'green' && !p.sentBack && p.review !== 'changes' && p.review !== 'required';
    });
    return {
      repo,
      queues: distinct([...queuesOf.values()].flat()),
      queuesOf,
      waiting: waits.map((number) => {
        const p = read.get(`${repo}#${number}`);
        const title = titles.get(number) ?? null;
        if (!p) return { number, title, why: words.rvPrUnread, state: 'waiting' as const };
        if (p.sentBack) return { number, title, why: words.rvPrChanges, state: 'sent-back' as const };
        // F-241-T03: its review, beside checks that still run.
        const review = p.reviewed && words[REVIEWED[p.reviewed]];
        if (p.status !== 'green')
          return {
            number,
            title,
            why: [
              prStateText(p, words) ?? words.rvPrUnread,
              ...(review && p.status === 'pending' ? [review] : []),
            ].join(' · '),
            state:
              p.status === 'pending' && p.checks.total
                ? ('running' as const)
                : p.status === 'draft'
                  ? ('sent-back' as const)
                  : BROKEN.has(p.status)
                    ? ('failed' as const)
                    : ('waiting' as const),
          };
        return {
          number,
          title,
          why: review ?? (p.review === 'required' ? words.rvPrReview : words.rvPrWaitsTrain),
          state: 'waiting' as const,
        };
      }),
      trains,
      noTrainReason: checks
        ? words.rvLbNoTrainChecks.split('|')[checks === 1 ? 0 : 1]!.replace('{n}', String(checks))
        : ready
          ? running.has(repo)
            ? words.rvLbNoTrainNext
            : words.rvLbNoLander
          : words.rvLbNoTrainNone,
    };
  });
}
