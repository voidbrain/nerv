/**
 * F-192-T06: the lander role. For each project of the solution, a round every few minutes: the open pull requests are
 * read, those that may land are given to the project's one lander (src/lander.ts), and every other one gets its reason.
 * What lands by itself: the derived closings; a push the owner approved (F-191-T11); and, once the review rule is here,
 * everything of ours that it lets through (owner, 2026-12-25 and 2026-12-30). Plain TypeScript.
 */
import type { ApprovedPush } from './auto-land.ts';
import { jobOfBranch } from './lander.ts';
import { followupPrompt } from './lander-words.ts';
import { OWN_REVIEW, type LandingPr, type LandingPrs } from './landing-prs.ts';
import type { LandingRounds, LandingWord } from './landing-rounds.ts';
import {
  landFailure,
  landGreenPrs,
  prReviewed,
  prSentBack,
  type LanderLike,
  type LandGreenResult,
} from './queue-land.ts';

type Row = Record<string, unknown>;
type Project = { repo: string; base: string };

/**
 * Why a pull request may not land as far as its review goes, or null when it may. `row` has the fields of
 * `gh pr list --json` with its comments (LandingPrs.withReview).
 */
export type ReviewRule = (repo: string, row: Row) => string | null;

/**
 * The review rule of F-192-T04 and F-241-T06, which own what counts as reviewed. While it is null, only closings and
 * the pushes the owner approved land by themselves, and every other green pull request says so.
 */
export const REVIEW_RULE: ReviewRule | null = null;
export const RULE_MISSING =
  'green, but it does not land by itself: the review rule is not in NERV yet (F-192-T04, F-241-T06)';

export interface LandingDutyDeps {
  lander: LanderLike;
  rounds: LandingRounds;
  prs: LandingPrs;
  rule: ReviewRule | null;
  /** The open pull requests with their comments, for the pushes the owner approved. */
  listed(repo: string): Promise<unknown>;
  outside(repo: string): { pid: number; prs: number[] } | null;
  viewer(): Promise<string | null>;
  flakes: readonly { record: string; check: string }[];
  aggregates: readonly string[];
  rerun(target: { repo: string; pr: number; head: string }): Promise<string | boolean | null>;
  /** Proposes the repair of a pull request to the coding job that made it; false when it did not. */
  repair(job: string, prompt: string): boolean;
  tell(message: string): void;
}

/** Where an approved push stands with its review; null when it is approved. */
function reviewWords(row: Row): string | null {
  if (prSentBack(row)) return 'its review asks for changes';
  const said = prReviewed(row);
  return said === 'approved'
    ? null
    : said === 'outdated'
      ? 'its review is of an older commit'
      : 'no review approves it';
}

const WHERE = {
  job: 'its one repair is asked for',
  maker: 'whoever opened it has a day to repair it',
  owner: 'it is on the owner’s list',
};

export class LandingDuty {
  private readonly deps: LandingDutyDeps;
  private readonly rounds: LandingRounds;
  constructor(deps: LandingDutyDeps) {
    this.deps = deps;
    this.rounds = deps.rounds;
  }

  /** One project; `approved` are its pushes that the owner approved. Whatever goes wrong is written as the round's end. */
  async round(at: Project, approved: readonly ApprovedPush[]): Promise<void> {
    const { repo, base } = at;
    this.rounds.begin(repo);
    let open: LandingPr[] | null = null;
    let error: string | null = null;
    try {
      open = await this.deps.prs.read(repo, base, this.deps.rule !== null);
    } catch (e) {
      error = `Its pull requests were not read: ${landFailure(e)}.`;
    }
    try {
      const prs = open || approved.length ? await this.land(at, open, approved) : [];
      if (open) {
        this.rounds.open(
          repo,
          open.map((p) => p.number),
        );
        await this.rounds.prove(repo, (sha) => this.deps.prs.holds(repo, sha, base));
      }
      this.rounds.end(repo, error ? { error } : { prs });
    } catch (e) {
      this.rounds.end(repo, { error: error ?? `The round did not finish: ${landFailure(e)}.` });
      throw e;
    }
  }

  private async land(
    { repo, base }: Project,
    open: LandingPr[] | null,
    approved: readonly ApprovedPush[],
  ): Promise<LandingWord[]> {
    const { lander, rule } = this.deps;
    const rows = new Map<number, Row>((open ?? []).map((p) => [p.number, p.row]));
    const reviewed = new Map<number, string | null>();
    if (rule && !OWN_REVIEW.includes(repo))
      for (const p of open ?? [])
        if (!p.closing && !p.why) {
          const row = await this.deps.prs.withReview(repo, p);
          rows.set(p.number, row);
          reviewed.set(p.number, rule(repo, row));
        }
    if (approved.length) {
      const listed = await this.deps.listed(repo);
      for (const row of Array.isArray(listed) ? (listed as Row[]) : []) rows.set(row.number as number, row);
    }
    const closings = new Set((open ?? []).filter((p) => p.closing).map((p) => p.number));
    const pushed = (pr: number, head: string) => approved.some((p) => p.pr === pr && p.heads.includes(head));
    /** What this role answers for: the rest is only told why it waits. */
    const ours = (pr: number, head: string, to: unknown) =>
      to === base && (closings.has(pr) || pushed(pr, head) || reviewed.get(pr) === null);
    const oursRow = (pr: number) => {
      const row = rows.get(pr);
      // A red one was not asked for its review: with the rule on, each of the owner's own is repaired.
      const own = rule !== null && !OWN_REVIEW.includes(repo) && open?.some((p) => p.number === pr && p.mine);
      return !!row && row.baseRefName === base && (own || ours(pr, String(row.headRefOid), base));
    };
    const result = await landGreenPrs(repo, {
      lander,
      list: async () => [...rows.values()],
      outside: this.deps.outside,
      viewer: this.deps.viewer,
      flakes: this.deps.flakes,
      aggregates: this.deps.aggregates,
      rerun: async (t) => (oursRow(t.pr) ? this.deps.rerun(t) : null),
      only: (g) => ours(g.pr, g.head, g.base),
      closings,
    });
    const back = this.sendBack(repo, base, rows, result, oursRow);
    return (open ?? []).map((p) => this.word(repo, p, rows.get(p.number)!, result, back, reviewed, pushed));
  }

  /** Each of ours that failed goes to a repair once, then to the owner. */
  private sendBack(
    repo: string,
    base: string,
    rows: ReadonlyMap<number, Row>,
    result: LandGreenResult,
    ours: (pr: number) => boolean,
  ): Map<number, string> {
    const said = new Map<number, string>();
    const busy = this.deps.lander.rows().filter((r) => r.repo === repo && ['waiting', 'running'].includes(r.state));
    for (const f of result.failing) {
      // Changes a review asks for are F-192-T05's.
      if (!ours(f.pr) || f.why === 'changes requested' || busy.some((r) => r.pr === f.pr)) continue;
      const row = rows.get(f.pr)!;
      const why = f.why === 'conflicts with its base' ? `it conflicts with ${base}` : f.why;
      const target = { repo, pr: f.pr, head: String(row.headRefOid), why };
      const to = this.back(target, jobOfBranch(String(row.headRefName)));
      said.set(f.pr, `${why}; ${WHERE[to]}`);
    }
    return said;
  }

  /** The one repair of a pull request that did not land, or the owner's list; the owner is told once. */
  back(target: { repo: string; pr: number; head: string; why: string }, job: string | null): 'job' | 'maker' | 'owner' {
    const { repo, pr, head, why } = target;
    const ask = () => {
      try {
        return !!job && this.deps.repair(job, followupPrompt({ repo, pr, reason: why }));
      } catch {
        return false;
      }
    };
    const { to, fresh } = this.rounds.sendBack(repo, pr, head, why, ask);
    // The lander has already said that it gave one up.
    if (to === 'owner' && fresh && !why.startsWith('did not land'))
      this.deps.tell(`${repo}#${pr} does not land and is on your list: ${why}.`);
    return to;
  }

  private word(
    repo: string,
    p: LandingPr,
    row: Row,
    result: LandGreenResult,
    back: ReadonlyMap<number, string>,
    reviewed: ReadonlyMap<number, string | null>,
    pushed: (pr: number, head: string) => boolean,
  ): LandingWord {
    const waits = (why: string) => ({ pr: p.number, lands: false, why });
    const own = this.deps.lander
      .rows()
      .filter((r) => r.repo === repo && r.pr === p.number)
      .at(-1);
    if (own?.state === 'waiting' || own?.state === 'running')
      return {
        pr: p.number,
        lands: true,
        why: own.state === 'running' ? 'a lander lands it now' : 'given to the lander',
      };
    if (result.reran?.some((r) => r.pr === p.number)) return waits('a check known to be unsteady runs once more');
    const held = back.get(p.number) ?? p.why;
    if (held) return waits(held);
    const review = p.closing
      ? null
      : pushed(p.number, p.head)
        ? reviewWords(row)
        : OWN_REVIEW.includes(repo)
          ? `${repo} has its own review`
          : this.deps.rule
            ? (reviewed.get(p.number) ?? null)
            : RULE_MISSING;
    if (review) return waits(review);
    const sentBack = result.failing.find((f) => f.pr === p.number);
    if (sentBack) return waits(sentBack.why);
    const why = result.outside
      ? `another lander (process ${result.outside.pid}) works on this project`
      : result.running
        ? 'the lander works on others of this project first'
        : 'it is asked for in the next round';
    return { pr: p.number, lands: true, why };
  }

  /** Just before it lands: why a pull request the role asked for may not land any more, or null. */
  async refusal({ repo, base }: Project, pr: number, head: string, closing: boolean): Promise<string | null> {
    if (closing) return this.deps.prs.refusal(repo, pr, head, base);
    if (!this.deps.rule || OWN_REVIEW.includes(repo)) return 'its approval no longer holds';
    const now = await this.deps.prs.one(repo, pr, base);
    if (now.head !== head) return 'it has a new commit';
    return now.why ?? this.deps.rule(repo, await this.deps.prs.withReview(repo, now));
  }
}
