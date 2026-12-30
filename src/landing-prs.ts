/**
 * F-192-T06: the open pull requests of a repository as the lander role reads them, through GitHub's REST interface: which
 * may land, and of every other one why it may not, in plain words. A derived closing (the branches of the coordinator's
 * daily closing and of NERV's own closing sweep) lands without a review while it changes only docs/work and docs/archive
 * (owner, 2026-12-30). The rows have the shape of `gh pr list --json`, so what reads those reads these. Plain TypeScript.
 */
import { parsePrState } from './pr-state.ts';
import type { GhRun } from './released-prerequisites.ts';
import { TRAIN } from './step-landing.ts';
import { SWEEP_BRANCH } from './sweep-pr.ts';

const OWNER = 'voidbrain';
/** Its changes reach every project, so its pull requests have a review of their own. */
export const OWN_REVIEW: readonly string[] = ['project-harness'];
const BACKLOG_ONLY = /^docs\/(?:work|archive)\/(?!.*(?:^|\/)\.\.(?:\/|$))/;
const PAGE = 100;

type Raw = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const of = (v: unknown, key: string): unknown => (v as Raw | null | undefined)?.[key];

export interface LandingPr {
  number: number;
  head: string;
  branch: string;
  /** The owner's own, not a draft, for the default branch: the lander role may care for it. */
  mine: boolean;
  /** A derived closing that needs no review. */
  closing: boolean;
  /** Why it may not land, a missing review left out; null when nothing else holds it. */
  why: string | null;
  row: Raw;
}

/** Every page of a REST list; `key` names the list inside an answer that is not one. */
async function pages(gh: GhRun, path: string, key?: string): Promise<Raw[]> {
  const all: Raw[] = [];
  for (let page = 1; ; page++) {
    const answer: unknown = JSON.parse(
      await gh(['api', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`]),
    );
    const list = key ? of(answer, key) : answer;
    if (!Array.isArray(list)) throw new Error('GitHub answered something that is not a list');
    all.push(...(list as Raw[]));
    if (list.length < PAGE) return all;
  }
}

/** What the list alone says: a pull request that is not ours, a draft, one for another branch. */
function heldAtSight(repo: string, pull: Raw, base: string): string | null {
  const from = text(of(of(pull.head, 'repo'), 'full_name'));
  if (from.toLowerCase() !== `${OWNER}/${repo}`.toLowerCase())
    return 'not ours: it comes from another copy of the project';
  const by = text(of(pull.user, 'login'));
  if (by !== OWNER) return `not ours: ${by || 'somebody else'} opened it`;
  if (pull.draft === true) return 'it is a draft';
  if (text(of(pull.base, 'ref')) !== base)
    return `it goes to ${text(of(pull.base, 'ref')) || 'an unknown branch'}, not to ${base}`;
  return TRAIN.test(text(of(pull.head, 'ref'))) ? 'it is a train that a lander is landing' : null;
}

const rowOf = (repo: string, pull: Raw, checks: readonly Raw[] = []): Raw => ({
  number: pull.number,
  title: pull.title,
  state: text(pull.state).toUpperCase(),
  isDraft: pull.draft === true,
  isCrossRepository: text(of(of(pull.head, 'repo'), 'full_name')).toLowerCase() !== `${OWNER}/${repo}`.toLowerCase(),
  mergeable: pull.mergeable === true ? 'MERGEABLE' : pull.mergeable === false ? 'CONFLICTING' : 'UNKNOWN',
  mergeStateStatus: text(pull.mergeable_state).toUpperCase() || 'UNKNOWN',
  headRefOid: of(pull.head, 'sha'),
  baseRefName: of(pull.base, 'ref'),
  headRefName: of(pull.head, 'ref'),
  headRepositoryOwner: { login: text(of(of(of(pull.head, 'repo'), 'owner'), 'login')) },
  reviewDecision: '',
  statusCheckRollup: checks,
});

/** Every check of a commit: the runs, and the older kind that has only a state. */
async function checksOf(gh: GhRun, repo: string, head: string): Promise<Raw[]> {
  const at = `repos/${OWNER}/${repo}/commits/${head}`;
  const runs = await pages(gh, `${at}/check-runs`, 'check_runs');
  const states = await pages(gh, `${at}/status`, 'statuses');
  return [
    ...runs.map((c) => ({
      name: c.name,
      status: text(c.status).toUpperCase(),
      conclusion: text(c.conclusion).toUpperCase(),
      detailsUrl: c.details_url,
    })),
    ...states.map((s) => ({ context: s.context, state: text(s.state).toUpperCase(), targetUrl: s.target_url })),
  ];
}

/** The first path a closing may not change, or null. A file that moved is judged at both its places. */
export function outsideBacklog(files: readonly Raw[]): string | null {
  const paths = files.flatMap((f) => [
    text(f.filename),
    ...(f.previous_filename === undefined ? [] : [text(f.previous_filename)]),
  ]);
  return paths.find((p) => !BACKLOG_ONLY.test(p)) ?? null;
}

/** Whether a pull request with a closing's branch changes the backlog only, at this head; else why it is no closing. */
async function closingRefusal(gh: GhRun, repo: string, pull: Raw): Promise<string | null> {
  if (OWN_REVIEW.includes(repo)) return `${repo} has its own review`;
  const files = await pages(gh, `repos/${OWNER}/${repo}/pulls/${pull.number as number}/files`);
  // GitHub lists 3,000 files at most: what is not listed is not known.
  if (!files.length || files.length !== pull.changed_files) return 'not all the files it changes could be read';
  const outside = outsideBacklog(files);
  return outside === null ? null : `it changes ${outside.slice(0, 120)}, which is not the backlog`;
}

/** What holds a pull request apart from its review, from its own answer and its checks. */
function heldByChecks(repo: string, row: Raw, base: string): string | null {
  const pr = parsePrState(repo, row.number as number, row);
  if (pr.status === 'conflict') return `it conflicts with ${base}`;
  if (pr.checks === 'failed') return `a check is red: ${pr.failed.slice(0, 5).join(', ')}`;
  if (pr.checks === 'none') return 'no check has run on it yet';
  if (pr.checks !== 'pending') return null;
  // None of them runs: what they wait for is a free machine at GitHub.
  const open = (row.statusCheckRollup as Raw[]).filter((c) => c.status !== undefined && c.status !== 'COMPLETED');
  return open.length && open.every((c) => c.status === 'QUEUED')
    ? 'it waits for GitHub’s runners'
    : 'its checks still run';
}

/** One pull request read whole. The files are of the head that is judged: a push meanwhile throws. */
async function readOne(gh: GhRun, repo: string, number: number, base: string): Promise<LandingPr> {
  const path = `repos/${OWNER}/${repo}/pulls/${number}`;
  const read = async () => JSON.parse(await gh(['api', path])) as Raw;
  const pull = await read();
  const [head, branch] = [text(of(pull.head, 'sha')), text(of(pull.head, 'ref'))];
  const known = { number, head, branch };
  const sight = text(pull.state) === 'open' ? heldAtSight(repo, pull, base) : 'it is no longer open';
  if (sight) return { ...known, mine: false, closing: false, why: sight, row: rowOf(repo, pull) };
  const row = rowOf(repo, pull, await checksOf(gh, repo, head));
  const why = heldByChecks(repo, row, base);
  if (!SWEEP_BRANCH.test(branch)) return { ...known, mine: true, closing: false, why, row };
  const refusal = await closingRefusal(gh, repo, pull);
  if (text(of((await read()).head, 'sha')) !== head) throw new Error(`#${number} got a new commit while it was read`);
  return { ...known, mine: true, closing: refusal === null, why: why ?? refusal, row };
}

/** Another pull request than a closing is read whole again after this long, or when it changed. */
const AGAIN_MS = 15 * 60_000;

export class LandingPrs {
  private readonly gh: GhRun;
  private readonly kept = new Map<string, { at: number; updated: string; pr: LandingPr }>();
  constructor(gh: GhRun) {
    this.gh = gh;
  }

  /** Every open pull request of the repository; `all`: none from memory. */
  async read(repo: string, base: string, all: boolean, now = Date.now()): Promise<LandingPr[]> {
    const open = await pages(this.gh, `repos/${OWNER}/${repo}/pulls?state=open`);
    const out: LandingPr[] = [];
    for (const pull of open) {
      const number = pull.number as number;
      const [head, branch] = [text(of(pull.head, 'sha')), text(of(pull.head, 'ref'))];
      const why = heldAtSight(repo, pull, base);
      if (why) {
        out.push({ number, head, branch, mine: false, closing: false, why, row: rowOf(repo, pull) });
        continue;
      }
      const key = `${repo}#${number}`;
      const updated = `${head} ${text(pull.updated_at)}`;
      let kept = this.kept.get(key);
      if (!kept || all || SWEEP_BRANCH.test(branch) || kept.updated !== updated || now - kept.at >= AGAIN_MS)
        this.kept.set(key, (kept = { at: now, updated, pr: await readOne(this.gh, repo, number, base) }));
      out.push(kept.pr);
    }
    for (const key of this.kept.keys())
      if (key.startsWith(`${repo}#`) && !open.some((p) => key === `${repo}#${p.number as number}`))
        this.kept.delete(key);
    return out;
  }

  /** One pull request, read now. */
  one(repo: string, number: number, base: string): Promise<LandingPr> {
    return readOne(this.gh, repo, number, base);
  }

  /** Just before it lands: why this pull request is no closing that may land on this head, or null. */
  async refusal(repo: string, number: number, head: string, base: string): Promise<string | null> {
    const pr = await this.one(repo, number, base);
    if (pr.head !== head) return 'it has a new commit';
    return pr.why ?? (pr.closing ? null : 'it is not a closing of the backlog');
  }

  /** The row with its comments and what GitHub's own reviews ask, for the verdict readers of src/queue-land.ts. */
  async withReview(repo: string, pr: LandingPr): Promise<Raw> {
    const comments = await pages(this.gh, `repos/${OWNER}/${repo}/issues/${pr.number}/comments`);
    const reviews = await pages(this.gh, `repos/${OWNER}/${repo}/pulls/${pr.number}/reviews`);
    const last = new Map<string, string>();
    for (const r of reviews)
      if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(text(r.state)))
        last.set(text(of(r.user, 'login')), text(r.state));
    return {
      ...pr.row,
      reviewDecision: [...last.values()].includes('CHANGES_REQUESTED') ? 'CHANGES_REQUESTED' : '',
      comments: comments.map((c) => ({
        author: { login: text(of(c.user, 'login')) },
        authorAssociation: c.author_association,
        body: c.body,
      })),
    };
  }

  /** Whether the project's default branch holds a commit: the proof that a landing took place. */
  async holds(repo: string, sha: string, base: string): Promise<boolean> {
    const said = (await this.gh(['api', `repos/${OWNER}/${repo}/compare/${sha}...${base}`, '--jq', '.status'])).trim();
    if (!['ahead', 'identical', 'behind', 'diverged'].includes(said))
      throw new Error('GitHub did not compare the commits');
    return said === 'ahead' || said === 'identical';
  }
}
