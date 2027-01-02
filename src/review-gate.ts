/**
 * F-241-T06, B-472-T01: the one rule that says whether a pull request may land. Every agent posts as the same GitHub
 * user, so a comment proves nothing: an approval counts only when NERV ran the review itself and recorded it
 * (src/pr-reviews.ts), or when the owner approved this very commit on NERV's card. A comment can only hold a PR back.
 * NERV's lander asks here before it starts and while it runs, and tools/merge-when-green.mjs just before each merge
 * (`landing.mergeCheck` in .harness.json, F-191-T26). What cannot be read may not land. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { IncomingMessage } from 'node:http';
import { readConfig } from './config.ts';
import { ghAsync } from './flaky-rerun.ts';
import { waitsForOwner } from './owner-answer.ts';
import type { MayLand } from './may-land.ts';
import { isOwnMachine } from './pr-wait.ts';
import { reviewStand, type PrReviews, type ReviewRow } from './pr-reviews.ts';
import { ghViewer, outsideLander, readOpenPrList, verdicts } from './queue-land.ts';
import type { GhRun } from './released-prerequisites.ts';
import { onlyBaseMergedAfter, readReviewPr, ReviewReads } from './review-reads.ts';
import { VerdictLook } from './verdict-look.ts';

const at = (iso: string | null) => `${iso?.slice(0, 16).replace('T', ' ')} UTC`;

/** Why the newest commit has no approval, from how its own review stands. */
export function missingReview(row: ReviewRow | undefined, older: ReviewRow | undefined, now: Date): string {
  if (!row) {
    if (older?.state === 'approved') return `its approval is of another commit (${older.head.slice(0, 8)})`;
    return 'its newest commit has no review yet: NERV has it read once its checks are green';
  }
  const note = row.note ? `: ${row.note}` : '';
  const stand = reviewStand(row, now);
  if (stand === 'waiting') return `its review has not begun${note}`;
  if (stand === 'late') return `its review is late, asked ${at(row.asked)}${note}`;
  if (stand === 'running') return `its review is running since ${at(row.started)}`;
  if (stand === 'stuck') return `its review is stuck since ${at(row.started)}`;
  if (stand === 'failed')
    return row.tries > 1 ? `its review failed ${row.tries} times${note}` : `its review failed${note}`;
  return stand === 'changes' ? 'changes requested' : `it was read as a ${row.class} change and is more than that`;
}

/** The commits of a PR that the owner himself approved on NERV's card (`coding.approve_pr`), each with when. */
export function ownerApprovals(db: DatabaseSync, repo: string, pr: number): { head: string; at: number }[] {
  const rows = db
    .prepare(
      `SELECT json_extract(x.args,'$.head') AS head, a.decided FROM actions x JOIN approvals a ON a.action_id=x.id
       WHERE x.tool='coding.approve_pr' AND a.decision='approve' AND a.source IN ('dashboard','telegram')
         AND json_extract(x.args,'$.repo')=? AND CAST(json_extract(x.args,'$.pr') AS INTEGER)=?`,
    )
    .all(repo, pr) as { head: unknown; decided: string | null }[];
  return rows.flatMap((r) =>
    typeof r.head === 'string' && r.decided ? [{ head: r.head, at: Date.parse(r.decided) }] : [],
  );
}

export interface ReviewGateDeps {
  reviews(): PrReviews;
  gh: GhRun;
  repos(): readonly string[];
  /** The GitHub user NERV and its agents post as. */
  viewer(): Promise<string | null>;
  ownerApproved(repo: string, pr: number): { head: string; at: number }[];
  now?(): Date;
}

export class ReviewGate {
  private readonly deps: ReviewGateDeps;
  private readonly reads: ReviewReads;
  constructor(deps: ReviewGateDeps) {
    this.deps = deps;
    this.reads = new ReviewReads(deps.gh);
  }

  /**
   * Whether the newest commit of a PR may land. A GitHub that does not answer throws: the caller then keeps it out.
   * `alone`: a lander that starts by itself asks. It takes only what the owner's own user opened, unless the owner
   * approved that commit.
   */
  async mayLand(repo: string, n: number, alone = false): Promise<MayLand> {
    if (!this.deps.repos().includes(repo)) throw new Error(`${repo} is not one of codingRepos`);
    const pr = await readReviewPr(this.deps.gh, repo, n);
    const { head } = pr;
    const no = (why: string, verdict: MayLand['verdict'] = 'NONE'): MayLand => ({ verdict, head, why });
    if (pr.state !== 'OPEN') return no('it is no longer open');
    if (pr.fork) return no('it comes from another copy of the project: NERV reviews and lands only our own branches');
    const refused = verdicts(pr.comments, await this.deps.viewer()).filter((v) => v.verdict === 'CHANGES');
    if (pr.reviewDecision === 'CHANGES_REQUESTED') return no('changes requested', 'CHANGES');
    const kind = await this.reads.classOf(pr);
    // Changes asked after the approval end it, whatever commit they name. GitHub's times are whole seconds.
    const later = (when: number) => refused.some((v) => !(Date.parse(v.at ?? '') + 1000 <= when));
    if (this.deps.ownerApproved(repo, n).some((o) => o.head === head && !later(o.at)))
      return { verdict: 'APPROVE', head, why: null };
    const rows = this.deps
      .reviews()
      .of(repo, n)
      .filter((r) => r.state !== 'gone');
    const holds = kind === 'none' ? null : await this.reads.approval(pr, kind, rows);
    // B-472: only a newer review of NERV or the owner's card ends changes asked of this commit, of one after which only
    // the base was merged in, or of none it names; never a comment, nor a review asked for before them.
    const ofThis = refused.some((v) => !v.head || v.head === head || onlyBaseMergedAfter(pr, v.head));
    if (ofThis && (!holds || later(Date.parse(holds.asked)))) return no('changes requested', 'CHANGES');
    if (alone && `${pr.author}/` !== OWNER) return no(`not ours: ${pr.author || 'somebody else'} opened it`);
    // No model's approval, and no change of records alone, stands in for the owner's own answer: only his card on this
    // very commit, above.
    const owner = await waitsForOwner(this.deps.gh, pr, await this.reads.filesOf(pr));
    if (owner) return no(owner);
    if (kind === 'none') return { verdict: 'APPROVE', head, why: null };
    if (holds)
      return later(Date.parse(holds.ended ?? ''))
        ? no('changes requested', 'CHANGES')
        : { verdict: 'APPROVE', head, why: null };
    const own = rows.find((r) => r.head === head && r.base === pr.base);
    if (!own && `${pr.author}/` !== OWNER)
      return no(`${pr.author || 'somebody else'} opened it: NERV has it not read, only the owner approves it`);
    return no(
      missingReview(own, rows.at(-1), this.deps.now?.() ?? new Date()),
      own?.state === 'changes' ? 'CHANGES' : 'NONE',
    );
  }

  /** B-653: what one run of a lander watches meanwhile, read whole only when something changed. */
  watch(): (repo: string, pr: number) => Promise<MayLand> {
    const look = new VerdictLook({
      gh: this.deps.gh,
      mayLand: (repo, pr) => this.mayLand(repo, pr),
      reviews: (repo, pr) => this.deps.reviews().of(repo, pr),
    });
    return (repo, pr) => look.read(repo, pr);
  }

  /** Each with the commit that was judged, one after the other: a yes is for the commit that was asked. */
  async refusals(repo: string, prs: readonly Named[]): Promise<Judged[]> {
    const said: Judged[] = [];
    for (const { pr, head } of prs) said.push({ pr, ...(await this.judge(repo, pr, head)) });
    return said;
  }

  /** What src/queue-land.ts reads of a repository before it asks for a landing. */
  readonly landing = {
    list: readOpenPrList,
    outside: outsideLander,
    viewer: ghViewer,
    mayLand: (repo: string, pr: number) => this.mayLand(repo, pr, true),
  };

  /** The same for a lander that names the commit it would merge: null when it may, else the reason. */
  async refusal(repo: string, n: number, head: string): Promise<string | null> {
    return (await this.judge(repo, n, head)).why;
  }

  private async judge(repo: string, n: number, head: string): Promise<Omit<Judged, 'pr'>> {
    let said: MayLand;
    try {
      said = await this.mayLand(repo, n);
    } catch {
      return { head, why: 'its review could not be read' };
    }
    const now = said.head ?? head;
    if (said.verdict !== 'APPROVE') return { head: now, why: said.why ?? 'it has no approval' };
    return { head: now, why: now === head ? null : `it has a new commit (${now.slice(0, 8)})` };
  }
}

/** The gate of NERV's own database, projects and GitHub user. */
export function reviewGateOf(store: {
  db: DatabaseSync;
  home?: string;
  prThreads: { reviews: PrReviews };
}): ReviewGate {
  return new ReviewGate({
    reviews: () => store.prThreads.reviews,
    gh: (args) => ghAsync(args, 'review gate'),
    repos: () => (store.home ? (readConfig(store.home).codingRepos ?? []) : []).map((r) => r.id),
    viewer: ghViewer,
    ownerApproved: (repo, pr) => ownerApprovals(store.db, repo, pr),
  });
}

/** Where tools/merge-when-green.mjs asks (.harness.json `landing.mergeCheck`), of every PR just before it merges it. */
export const MERGE_CHECK_PATH = '/api/landing/may-merge';
const OWNER = 'voidbrain/';

type Named = { pr: number; head: string };
/** `why`: null when the commit `head` may land. */
type Judged = Named & { why: string | null };
type Asked = { repo: string; prs: Named[] };
function valid(b: Record<string, unknown>): b is Asked {
  const pr = (p: unknown) => {
    const v = p as { pr?: unknown; head?: unknown } | null;
    return (
      Number.isInteger(v?.pr) && (v!.pr as number) >= 1 && typeof v!.head === 'string' && /^[0-9a-f]{40}$/.test(v!.head)
    );
  };
  return (
    Object.keys(b).every((k) => k === 'repo' || k === 'prs') &&
    typeof b.repo === 'string' &&
    /^voidbrain\/[a-z0-9][a-z0-9-]*$/i.test(b.repo) &&
    Array.isArray(b.prs) &&
    b.prs.length >= 1 &&
    b.prs.length <= 50 &&
    b.prs.every(pr)
  );
}

export interface MergeCheckApi {
  mayMerge?(repo: string, prs: Named[]): Promise<Judged[]>;
}

/** What the serving process asks the process that holds the reviews. GitHub is read for each PR, so it may take long. */
export function mayMergeOf(service: {
  nervous: { call(method: 'landing.mayMerge', params: Asked, timeoutMs: number): Promise<unknown> };
}) {
  return async (repo: string, prs: Named[]) =>
    (await service.nervous.call('landing.mayMerge', { repo, prs }, 120_000)) as Judged[];
}

/**
 * The answer to a lander: for each PR it named, the commit it judged, and `ok` or the reason. It holds no token, so only this machine itself may
 * ask, and all it learns is whether a PR may land.
 */
export async function answerMergeCheck(
  store: MergeCheckApi,
  req: IncomingMessage,
  read: () => Promise<Record<string, unknown>>,
): Promise<{ status: number; value: unknown }> {
  if (!isOwnMachine(req)) return { status: 403, value: { error: 'Only this machine itself may ask what may merge.' } };
  try {
    const asked = await read();
    if (!valid(asked) || !store.mayMerge)
      return { status: 400, value: { error: 'Send { repo: "voidbrain/name", prs: [{ pr: number, head: commit }] }.' } };
    const answers = await store.mayMerge(asked.repo.slice(OWNER.length).toLowerCase(), asked.prs);
    return { status: 200, value: { prs: answers.map(({ pr, head, why }) => ({ pr, head, ok: why === null, why })) } };
  } catch {
    return { status: 503, value: { error: 'NERV could not say what may merge.' } };
  }
}
