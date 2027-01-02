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
    /** F-191-T30: NERV does not try it again on this head; `why` says who has it. */
    notLanded?: true;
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
  rvPrBackKeeper: string;
  rvPrBackAuthor: string;
  rvPrBackOwner: string;
}

/** The statuses that keep a PR from landing; one this page does not know is not a failure. */
const BROKEN: ReadonlySet<string> = new Set(['failed', 'conflict', 'closed', 'fork']);

const REVIEWED = { needed: 'rvPrReview', approved: 'rvPrApproved', outdated: 'rvPrOutdated' } as const;

/** F-191-T30: who has a PR that did not land. */
const WHO = { keeper: 'rvPrBackKeeper', author: 'rvPrBackAuthor', owner: 'rvPrBackOwner' } as const;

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
  // F-191-T30: one a lander or a train has again is theirs; the others have a card with no lander too.
  const flying = new Set(view.trains.filter((x) => !x.landed).flatMap((x) => x.members.map((n) => `${x.repo}#${n}`)));
  const left = (view.notLanded ?? []).filter((x) => !held.get(x.repo)?.has(x.pr) && !flying.has(`${x.repo}#${x.pr}`));
  for (const x of left) if (!held.has(x.repo)) held.set(x.repo, new Set());
  return [...held].map(([repo, all]) => {
    const who = new Map(left.flatMap((x) => (x.repo === repo ? [[x.pr, x.who] as const] : [])));
    const prs = [...new Set([...all, ...who.keys(), ...back(repo)])];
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
      if (who.has(n)) return false;
      const p = read.get(`${repo}#${n}`);
      return p?.status === 'pending' && !p.sentBack;
    }).length;
    const ready = waits.some((n) => {
      if (who.has(n)) return false;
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
        const has = who.get(number);
        if (has) return { number, title, why: words[WHO[has]], state: 'sent-back' as const, notLanded: true as const };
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

/** F-191-T30: the step that opened a pull request (`#12`), as the queues know it, else as the records name it; null for none the page has. */
export function prStep(
  batches: StepPrs,
  nodes: readonly { id: string; prs?: readonly { number: number }[] }[],
  repo: string,
  label: string,
): string | null {
  const pr = Number(label.replace('#', ''));
  const known = new Set(nodes.map((n) => n.id));
  const own = (id: string) => id.startsWith(`${repo}:`);
  const queued = batches.flatMap((b) => b.steps).find((s) => s.pr === pr && own(s.step) && known.has(s.step));
  return queued?.step ?? nodes.find((n) => own(n.id) && n.prs?.some((p) => p.number === pr))?.id ?? null;
}

/** F-191-T30: a PR's words on its lander's card; those of one that did not land open its step. */
export const opensStep = (
  lander: BoardLander,
  w: BoardLander['waiting'][number],
  batches: StepPrs,
  nodes: Parameters<typeof prStep>[1],
) => ({
  why: w.why,
  state: w.state,
  opens: !!w.notLanded && prStep(batches, nodes, lander.repo, `#${w.number}`) !== null,
});

/** F-191-T30: a card with PRs that did not land counts what needs work, in place of how many wait. */
export function needWork(
  lander: BoardLander,
  words: { rvLbNeedsWork: string; rvLbNeedWork: string },
): { waitingWord?: string } {
  if (!lander.waiting.some((w) => w.notLanded)) return {};
  const n = lander.waiting.filter((w) => w.state === 'failed' || w.state === 'sent-back').length;
  return { waitingWord: (n === 1 ? words.rvLbNeedsWork : words.rvLbNeedWork).replace('{count}', String(n)) };
}
