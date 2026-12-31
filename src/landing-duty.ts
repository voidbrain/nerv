/**
 * F-192-T06: the lander role. For each project of the solution, a round every few minutes: the open pull requests are
 * read, those that may land are given to the project's one lander (src/lander.ts), and every other one gets its reason.
 * What lands by itself: everything of ours that src/review-gate.ts lets through, the derived closings among it (owner,
 * 2026-12-25 and 2026-12-30), and the harness once a second model approved the newest commit. What others or bots
 * opened, and a draft, never do. Plain TypeScript.
 */
import type { ApprovedPush } from './auto-land.ts';
import { jobOfBranch } from './lander.ts';
import type { LandingPr, LandingPrs } from './landing-prs.ts';
import { LANDS_NOW, type LandingRounds, type LandingWord } from './landing-rounds.ts';
import type { MayLand } from './may-land.ts';
import { landFailure, landGreenPrs, type LanderLike, type LandGreenResult } from './queue-land.ts';

type Row = Record<string, unknown>;
type Project = { repo: string; base: string };

export interface LandingDutyDeps {
  lander: LanderLike;
  rounds: LandingRounds;
  prs: LandingPrs;
  /** F-241-T06: whether a pull request has the approval it needs (src/review-gate.ts). */
  mayLand(repo: string, pr: number): Promise<MayLand>;
  /** The open pull requests with their comments, for the pushes the owner approved. */
  listed(repo: string): Promise<unknown>;
  /** Why the pull request of this branch waits whatever its review says: a switch of the owner is off. */
  held(branch: string): string | null;
  outside(repo: string): { pid: number; prs: number[] } | null;
  viewer(): Promise<string | null>;
  flakes: readonly { record: string; check: string }[];
  aggregates: readonly string[];
  rerun(target: { repo: string; pr: number; head: string }): Promise<string | boolean | null>;
  /** Whether the project keeper repairs (config.json, `autoRepair`); when not, what does not land is the owner's. */
  repairs(): boolean;
  tell(message: string): void;
}

const WHERE = {
  keeper: 'the project keeper has it repaired',
  maker: 'whoever opened it has a day to repair it',
  owner: 'it is on the owner’s list',
};

export class LandingDuty {
  private readonly deps: LandingDutyDeps;
  private readonly rounds: LandingRounds;
  /** What this pass found on the owner's list. */
  private readonly red = new Map<string, { repo: string; pr: number; why: string }>();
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
      const read = await this.deps.prs.read(repo, base);
      open = read.map((p) => ({ ...p, why: p.why ?? this.deps.held(p.branch) }));
    } catch (e) {
      error = `Its pull requests were not read: ${landFailure(e)}.`;
    }
    try {
      const { prs, unread } = open || approved.length ? await this.land(at, open, approved) : { prs: [], unread: [] };
      // What could be read was landed or answered; the round is whole only when every review was read.
      if (unread.length) error ??= `The reviews of ${unread.map((n) => `#${n}`).join(', ')} could not be read.`;
      if (open) {
        this.rounds.open(
          repo,
          open.map((p) => p.number),
        );
        for (const p of open) if (p.mine && !p.why) this.rounds.fixed(repo, p.number, p.head);
        const unasked = await this.rounds.prove(repo, (sha) => this.deps.prs.holds(repo, sha, base));
        if (unasked.length)
          error ??= `The main branch could not be asked about ${unasked.map((n) => `#${n}`).join(', ')}.`;
      }
      this.rounds.end(repo, { error, prs: open && prs });
    } catch (e) {
      this.rounds.end(repo, { prs: null, error: error ?? `The round did not finish: ${landFailure(e)}.` });
      throw e;
    }
  }

  private async land(
    { repo, base }: Project,
    open: LandingPr[] | null,
    approved: readonly ApprovedPush[],
  ): Promise<{ prs: LandingWord[]; unread: number[] }> {
    const { lander } = this.deps;
    const rows = new Map<number, Row>((open ?? []).map((p) => [p.number, p.row]));
    // One answer for each pull request in a round; the lander asks again just before it lands.
    const answers = new Map<number, MayLand>();
    const unread: number[] = [];
    const mayLand = async (n: number): Promise<MayLand> => {
      const no = { verdict: 'NONE', head: null, why: 'its review could not be read' } as const;
      const said =
        answers.get(n) ??
        (await this.deps.mayLand(repo, n).catch(() => {
          unread.push(n);
          return no;
        }));
      answers.set(n, said);
      return said;
    };
    for (const p of open ?? []) if (!p.why) await mayLand(p.number);
    if (approved.length) {
      const listed = await this.deps.listed(repo);
      for (const row of Array.isArray(listed) ? (listed as Row[]) : []) rows.set(row.number as number, row);
    }
    const closings = new Set((open ?? []).filter((p) => p.closing).map((p) => p.number));
    const pushed = (pr: number, head: string) => approved.some((p) => p.pr === pr && p.heads.includes(head));
    /** What this role answers for: the rest is only told why it waits. */
    const ours = (pr: number, head: string, to: unknown) =>
      to === base && (pushed(pr, head) || (answers.get(pr)?.verdict === 'APPROVE' && answers.get(pr)?.head === head));
    const oursRow = (pr: number) => {
      const row = rows.get(pr);
      // A red one was not asked for its review: each of the owner's own is repaired.
      const own = open?.some((p) => p.number === pr && p.mine);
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
      mayLand: (_repo, n) => mayLand(n),
    });
    const back = this.sendBack(repo, base, rows, result, oursRow);
    return { prs: (open ?? []).map((p) => this.word(repo, p, result, back, answers.get(p.number))), unread };
  }

  /** Each of ours that failed goes back for its repair. */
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
      // The keeper reads the changes a review asks for from the review itself (src/keeper-prs.ts).
      if (!ours(f.pr) || f.why === 'changes requested' || busy.some((r) => r.pr === f.pr)) continue;
      const row = rows.get(f.pr)!;
      const why = f.why === 'conflicts with its base' ? `it conflicts with ${base}` : f.why;
      const target = { repo, pr: f.pr, head: String(row.headRefOid), why };
      const to = this.back(target, jobOfBranch(String(row.headRefName)));
      said.set(f.pr, `${why}; ${WHERE[to]}`);
    }
    return said;
  }

  /**
   * A pull request that did not land goes to the project keeper, one nobody's coding job made only after a day. With the
   * repairs switched off it is on the owner's list instead, and `tellRed` tells him, once.
   */
  back(target: { repo: string; pr: number; head: string; why: string }, job: string | null): keyof typeof WHERE {
    const { repo, pr, head, why } = target;
    const { to } = this.rounds.sendBack(repo, pr, head, why, !!job);
    if (to === 'maker' || this.deps.repairs()) return to;
    // The lander has already said that it gave one up.
    if (!why.startsWith('did not land')) this.red.set(`${repo}#${pr}`, { repo, pr, why });
    return 'owner';
  }

  /** At the end of a pass: those that came on the owner's list, in one notice a day with a line each. */
  tellRed(): void {
    const red = [...this.red.values()];
    this.red.clear();
    const due = this.rounds.owed(red);
    if (due.length === 1)
      this.deps.tell(`${due[0]!.repo}#${due[0]!.pr} does not land and is on your list: ${due[0]!.why}.`);
    else if (due.length)
      this.deps.tell(
        [
          `${due.length} pull requests do not land and are on your list:`,
          ...due.map(({ repo, pr, why }) => `${repo}#${pr} · ${why}`),
        ].join('\n'),
      );
  }

  private word(
    repo: string,
    p: LandingPr,
    result: LandGreenResult,
    back: ReadonlyMap<number, string>,
    said: MayLand | undefined,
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
        why: own.state === 'running' ? LANDS_NOW : 'given to the lander',
      };
    if (result.reran?.some((r) => r.pr === p.number)) return waits('a check known to be unsteady runs once more');
    const held = back.get(p.number) ?? p.why;
    if (held) return waits(held);
    if (p.draft && said?.verdict === 'APPROVE' && said.head === p.head)
      return waits('it is approved, and NERV makes it ready next');
    if (said?.verdict !== 'APPROVE') return waits(said?.why ?? 'it has no approval');
    if (said.head !== p.head) return waits('it has a new commit');
    const sentBack = result.failing.find((f) => f.pr === p.number);
    if (sentBack) return waits(sentBack.why);
    const why = result.outside
      ? `another lander (process ${result.outside.pid}) works on this project`
      : result.running
        ? 'the lander works on others of this project first'
        : 'it is asked for in the next round';
    return { pr: p.number, lands: true, why };
  }

  /** Just before it lands: why a pull request the role asked for may not land any more, or null; the lander asks the gate. */
  async refusal({ repo, base }: Project, pr: number, head: string, closing: boolean): Promise<string | null> {
    if (closing) return this.deps.prs.refusal(repo, pr, head, base);
    const now = await this.deps.prs.one(repo, pr, base);
    if (now.head !== head) return 'it has a new commit';
    return now.why ?? (now.draft ? 'it is a draft' : this.deps.held(now.branch));
  }
}
