/**
 * F-238-T04: the landing board (owner layout 2026-12-18): one lander per repository with a lander running, with the
 * PRs it waits on and why, the queues its PRs came from, and its trains in flight or why there is none. From what the
 * Landing zone reads (src/landing-zone.ts) and the queue store's batches. No Node import: the River uses it.
 */
import { prStateText, type PrStateWords } from './batch-landing.ts';
import type { LandingTrainView, LandingZoneView } from './landing-zone.ts';

export interface BoardLander {
  repo: string;
  /** The numbers of the queues whose steps opened its PRs. */
  queues: number[];
  waiting: { number: number; title: string | null; why: string }[];
  /** Its trains in flight. */
  trains: LandingTrainView[];
  noTrain: string;
}

/** `rvLbNoTrainChecks` with {n}, "one|many". */
export interface BoardWords extends PrStateWords {
  rvPrWaitsTrain: string;
  rvPrReview: string;
  rvPrChanges: string;
  rvPrUnread: string;
  rvLbNoTrain: string;
  rvLbNoTrainChecks: string;
}

export function landingBoard(
  view: Extract<LandingZoneView, { state: 'ready' }>,
  batches: readonly { queue: number; steps: readonly { step: string; pr?: number | null }[] }[],
  words: BoardWords,
): BoardLander[] {
  const read = new Map(view.prs.map((p) => [`${p.repo}#${p.number}`, p]));
  // A train in flight always has its lander, and NERV's own landing waits for one: their repositories have a card too.
  const held = new Map((view.landers ?? []).map((l) => [l.repo, new Set(l.prs)]));
  for (const x of view.trains) {
    if (x.landed) continue;
    const prs = held.get(x.repo) ?? new Set<number>();
    for (const n of x.number === null ? x.members : []) prs.add(n);
    held.set(x.repo, prs);
  }
  return [...held].map(([repo, all]) => {
    const prs = [...all];
    // The lander's own row of the Landing zone (no train PR yet) names its waiting PRs.
    const titles = new Map(view.trains.flatMap((x) => (x.repo === repo ? x.prs.map((p) => [p.number, p.title]) : [])));
    const trains = view.trains.filter((x) => x.repo === repo && !x.landed && x.number !== null);
    const carried = new Set(trains.flatMap((x) => x.members));
    const waits = prs.filter((n) => !carried.has(n));
    const mine = new Set([...prs, ...carried].map((n) => `${repo}#${n}`));
    const checks = waits.filter((n) => read.get(`${repo}#${n}`)?.status === 'pending').length;
    return {
      repo,
      queues: [
        ...new Set(
          batches
            .filter((b) => b.steps.some((s) => typeof s.pr === 'number' && mine.has(`${s.step.split(':')[0]}#${s.pr}`)))
            .map((b) => b.queue),
        ),
      ].sort((a, b) => a - b),
      waiting: waits.map((number) => {
        const p = read.get(`${repo}#${number}`);
        const why = !p
          ? words.rvPrUnread
          : p.status !== 'green'
            ? prStateText(p, words)
            : p.review === 'changes'
              ? words.rvPrChanges
              : p.review === 'required'
                ? words.rvPrReview
                : words.rvPrWaitsTrain;
        return { number, title: titles.get(number) ?? null, why };
      }),
      trains,
      noTrain: checks
        ? words.rvLbNoTrainChecks.split('|')[checks === 1 ? 0 : 1]!.replace('{n}', String(checks))
        : words.rvLbNoTrain,
    };
  });
}
