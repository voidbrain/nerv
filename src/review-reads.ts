/**
 * F-192-T04: what NERV reads from GitHub to have a pull request reviewed: the open PRs of a repository, the class of
 * each from the files it changes now (never the class stored when it was opened: a later commit may touch more), who
 * built it, and whether an approval still holds after only its base branch was merged in. Plain TypeScript.
 */
import { ALWAYS_READ } from './landing-prs.ts';
import { DEFAULT_OPUS } from './cloud-models.ts';
import { prReviewClass, RANK, reviewClass, reviewGlobs, type ReviewClass } from './review-class.ts';
import { onlyBaseMerged, sameChange } from './same-change.ts';
import type { GhRun } from './released-prerequisites.ts';
import { MOST_NEW_HOURS, newHours } from './step-texts.ts';
import type { ReviewRow } from './pr-reviews.ts';

const OWNER = 'voidbrain';
/** GitHub gives at most this many commits in one answer. */
const COMMITS = 100;
/** A repository's list of risky paths is read again after this long. */
const GLOBS_MS = 10 * 60_000;

export interface ReviewPr {
  repo: string;
  pr: number;
  title: string;
  body: string;
  author: string;
  draft: boolean;
  fork: boolean;
  head: string;
  branch: string;
  base: string;
  /** How many files it changes, as GitHub counts them. */
  changedFiles: number;
  conflict: boolean;
  checks: 'passed' | 'pending' | 'failed' | 'none';
  /** The newest commits, the oldest first; `cut`: there are more. */
  commits: { oid: string; headline: string; message: string; by: string; at: string }[];
  cut: boolean;
}

// One author a commit, not all: each list inside a list would cost a hundred times the hourly limit's points.
const FIELDS = `number title body isDraft isCrossRepository headRefOid headRefName baseRefName changedFiles mergeable
  author { login }
  commits(last: ${COMMITS}) { totalCount nodes { commit { oid messageHeadline message committedDate author { name } } } }
  tip: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;
const LIST = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, first: 20, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${FIELDS} } } } }`;

type Raw = Record<string, unknown>;
const at = (v: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((o, k) => (o as Raw | null)?.[k], v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const nodes = (v: unknown): Raw[] => {
  if (!Array.isArray(v)) throw new Error('GitHub answered something that is not a list');
  return v as Raw[];
};

function readPr(repo: string, raw: Raw): ReviewPr {
  const head = text(raw.headRefOid);
  const [branch, base] = [text(raw.headRefName), text(raw.baseRefName)];
  if (typeof raw.number !== 'number' || !/^[0-9a-f]{40}$/.test(head) || !branch || !base)
    throw new Error('GitHub answered something that is not a pull request');
  const state = text(at(nodes(at(raw, 'tip', 'nodes'))[0], 'commit', 'statusCheckRollup', 'state'));
  const commits = nodes(at(raw, 'commits', 'nodes')).map((n) => ({
    oid: text(at(n, 'commit', 'oid')),
    headline: text(at(n, 'commit', 'messageHeadline')),
    message: text(at(n, 'commit', 'message')),
    by: text(at(n, 'commit', 'author', 'name')),
    at: text(at(n, 'commit', 'committedDate')),
  }));
  return {
    repo,
    pr: raw.number,
    title: text(raw.title),
    body: text(raw.body),
    author: text(at(raw, 'author', 'login')),
    draft: raw.isDraft !== false,
    fork: raw.isCrossRepository !== false,
    head,
    branch,
    base,
    changedFiles: typeof raw.changedFiles === 'number' ? raw.changedFiles : -1,
    conflict: raw.mergeable === 'CONFLICTING',
    checks:
      state === 'SUCCESS'
        ? 'passed'
        : state === ''
          ? 'none'
          : ['FAILURE', 'ERROR'].includes(state)
            ? 'failed'
            : 'pending',
    commits,
    cut: at(raw, 'commits', 'totalCount') !== commits.length,
  };
}

/** Every open PR of voidbrain/`repo`. */
export async function openReviewPrs(gh: GhRun, repo: string): Promise<ReviewPr[]> {
  const all: ReviewPr[] = [];
  for (let after = ''; ;) {
    const args = [
      '-f',
      `query=${LIST}`,
      '-F',
      `owner=${OWNER}`,
      '-F',
      `name=${repo}`,
      ...(after ? ['-f', `after=${after}`] : []),
    ];
    const page = at(JSON.parse(await gh(['api', 'graphql', ...args])), 'data', 'repository', 'pullRequests');
    all.push(...nodes(at(page, 'nodes')).map((raw) => readPr(repo, raw)));
    if (at(page, 'pageInfo', 'hasNextPage') !== true) return all;
    after = text(at(page, 'pageInfo', 'endCursor'));
  }
}

/** One PR with what its reviews and comments say: the last 100 of these, each with its time. */
export interface ReadPr extends ReviewPr {
  state: string;
  reviewDecision: string;
  comments: unknown[];
}
const ONE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { state reviewDecision ${FIELDS}
    comments(last: 100) { nodes { author { login } authorAssociation body createdAt } } } } }`;

export async function readReviewPr(gh: GhRun, repo: string, pr: number): Promise<ReadPr> {
  const args = ['-f', `query=${ONE}`, '-F', `owner=${OWNER}`, '-F', `name=${repo}`, '-F', `number=${pr}`];
  const raw = at(JSON.parse(await gh(['api', 'graphql', ...args])), 'data', 'repository', 'pullRequest') as Raw;
  const comments = nodes(at(raw, 'comments', 'nodes'));
  return { ...readPr(repo, raw), state: text(raw.state), reviewDecision: text(raw.reviewDecision), comments };
}

/** The commit a branch of ours was taken from, as GitHub works it out, and the whole diff since. */
export const mergeBase = async (gh: GhRun, repo: string, base: string, head: string): Promise<string> => {
  const sha = (await gh(['api', `${compare(repo, base, head)}`, '--jq', '.merge_base_commit.sha'])).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub named no common commit');
  return sha;
};
/** How gh prints each file of a list: its name and, when it moved, its old one. */
const NAMES = '[.filename, .previous_filename // empty] | @json';
const namesOf = (said: string): string[][] =>
  said
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
/**
 * The files that changed between two commits of a branch, as GitHub lists them, one that moved at both its names; null
 * when it does not list them whole.
 */
export const filesBetween = async (gh: GhRun, repo: string, from: string, head: string): Promise<string[][] | null> => {
  const files = namesOf(await gh(['api', compare(repo, from, head), '--jq', `.files[] | ${NAMES}`]));
  return files.length && files.length < 300 ? files.sort((a, b) => (a[0]! < b[0]! ? -1 : 1)) : null;
};
const compare = (repo: string, base: string, head: string) =>
  `repos/${OWNER}/${repo}/compare/${encodeURIComponent(base)}...${head}`;

export class ReviewReads {
  private readonly gh: GhRun;
  private readonly classes = new Map<string, { class: ReviewClass; files: string[]; whole: boolean }>();
  private readonly globs = new Map<string, { at: number; verification: unknown }>();
  private readonly same = new Map<string, boolean>();
  constructor(gh: GhRun) {
    this.gh = gh;
  }

  /**
   * The class of a PR from the files it changes at this commit, each at its old and its new name, by the list of risky
   * paths on its base branch: the PR's own copy of that list decides nothing. Files GitHub does not list whole are
   * security, and so is every change of the harness.
   */
  async classOf(pr: ReviewPr, now = Date.now()): Promise<ReviewClass> {
    return (await this.changed(pr, now)).class;
  }

  /** The files a PR changes at this commit, one that moved at both its names. */
  async filesOf(pr: ReviewPr): Promise<readonly string[]> {
    return (await this.changed(pr, Date.now())).files;
  }

  /** The same, or null when GitHub does not list them all (it stops at 3,000). */
  async wholeFilesOf(pr: ReviewPr): Promise<readonly string[] | null> {
    const { files, whole } = await this.changed(pr, Date.now());
    return whole ? files : null;
  }

  private async changed(pr: ReviewPr, now: number): Promise<{ class: ReviewClass; files: string[]; whole: boolean }> {
    const key = `${pr.repo} ${pr.pr} ${pr.head} ${pr.base}`;
    const kept = this.classes.get(key);
    if (kept) return kept;
    const api = `repos/${OWNER}/${pr.repo}/pulls/${pr.pr}`;
    const said = await this.gh([...['api', '--paginate', `${api}/files?per_page=100`], ...['--jq', `.[] | ${NAMES}`]]);
    const files = namesOf(said);
    const verification = await this.verification(pr.repo, pr.base, now);
    const at = { repo: pr.repo, base: pr.base, head: pr.head };
    const many = (await newHours(this.gh, at, files as [string, string?][])) > MOST_NEW_HOURS;
    // The files are of the commit GitHub had when it was asked.
    if ((await this.gh(['api', api, '--jq', '.head.sha'])).trim() !== pr.head)
      throw new Error(`#${pr.pr} got a new commit while it was read`);
    const own = reviewGlobs(verification);
    const names = files.flat();
    const whole = files.length === pr.changedFiles;
    const listed =
      !whole || ALWAYS_READ.includes(pr.repo) ? 'security' : own ? reviewClass(names, own) : prReviewClass(names);
    const found = many && RANK[listed] < RANK.design ? 'design' : listed;
    const read = { class: found, files: names, whole };
    this.classes.set(key, read);
    return read;
  }

  private async verification(repo: string, base: string, now: number): Promise<unknown> {
    const key = `${repo} ${base}`;
    const kept = this.globs.get(key);
    if (kept && now - kept.at < GLOBS_MS) return kept.verification;
    const path = `repos/${OWNER}/${repo}/contents/.harness.json?ref=${encodeURIComponent(base)}`;
    let verification: unknown = null;
    try {
      const file = await this.gh(['api', '-H', 'Accept: application/vnd.github.raw+json', path]);
      verification = (JSON.parse(file) as { verification?: unknown }).verification ?? null;
    } catch (e) {
      // A project with no such file goes by NERV's own list; an answer that did not come decides nothing.
      if (!/HTTP 404/.test(String((e as { stderr?: unknown }).stderr ?? ''))) throw e;
    }
    this.globs.set(key, { at: now, verification });
    return verification;
  }

  /**
   * The approval that holds for a PR now, or null: the newest verdict is an approval for the class it needs and for the
   * branch it goes to, and names its newest commit, or one after which only that branch was merged in and the PR changes
   * the same (F-241-T05).
   */
  async approval(pr: ReviewPr, needs: ReviewClass, rows: readonly ReviewRow[]): Promise<ReviewRow | null> {
    const last = rows
      .filter((r) => r.state === 'approved' || r.state === 'changes')
      .sort((a, b) => ended(b) - ended(a))[0];
    if (last?.state !== 'approved' || last.base !== pr.base || RANK[last.class] < RANK[needs]) return null;
    if (last.head === pr.head) return last;
    if (!onlyBaseMergedAfter(pr, last.head)) return null;
    const key = `${pr.repo} ${pr.base} ${last.head} ${pr.head}`;
    let holds = this.same.get(key);
    if (holds === undefined) {
      const diff = (head: string) =>
        this.gh(['api', compare(pr.repo, pr.base, head), '-H', 'Accept: application/vnd.github.diff']);
      // The newest commit first: one GitHub does not know yet is asked again. It knows that one and the base and not the
      // approved commit: that is gone, or has no history in common, and stays so.
      const now = await diff(pr.head);
      const before = await diff(last.head).catch((e: unknown) => {
        if (!/HTTP (?:404|422)/.test(String((e as { stderr?: unknown }).stderr ?? ''))) throw e;
        console.error(
          `Reviews: ${pr.repo}#${pr.pr}: GitHub cannot compare its approved commit any more; it is read again.`,
        );
        return null;
      });
      holds = before !== null && sameChange(before, now);
      this.same.set(key, holds);
    }
    return holds ? last : null;
  }
}

const ended = (r: ReviewRow) => Date.parse(r.ended ?? '') || 0;

/** The same for a PR as it is read here. */
export const onlyBaseMergedAfter = (pr: Pick<ReviewPr, 'commits' | 'head' | 'base'>, head: string): boolean =>
  onlyBaseMerged(pr.commits, head, pr.head, pr.base);

/**
 * The models that built a PR: those of NERV's own runs of its branch, and the ones its commits and its text name. A PR
 * of an agent with a commit that names none counts as built by the model most agents here run on, too, and so does a run
 * with no recorded model.
 */
export function buildersOf(
  pr: Pick<ReviewPr, 'commits' | 'cut' | 'body' | 'author'>,
  ran: readonly (string | null)[],
): string[] {
  const found = new Set<string>();
  const add = (words: string) => {
    let named = false;
    for (const m of words.matchAll(/\bclaude[ -](opus|sonnet|haiku|fable)[ -](\d+)[.-](\d{1,2})(?!\d)/gi)) {
      found.add(`claude-${m[1]!.toLowerCase()}-${m[2]}-${m[3]}`);
      named = true;
    }
    for (const m of words.matchAll(/\b(?:gpt|gemini)-[a-z0-9.-]*[a-z0-9]/gi)) {
      found.add(m[0].toLowerCase());
      named = true;
    }
    return named;
  };
  // A run whose model was not recorded: what the commits say of it proves nothing.
  for (const model of ran) if (!model || !add(model)) found.add(DEFAULT_OPUS);
  const unnamed = pr.commits.filter((c) => !add(`${c.message}\n${c.by}`)).length > 0;
  add(/^Acted by:.*$/m.exec(pr.body)?.[0] ?? '');
  if (!pr.cut && !found.size && /^dependabot(?:\[bot\])?$/.test(pr.author)) return ['dependabot'];
  // Commits that name no model, or that nobody read here.
  if (unnamed || pr.cut || !found.size) found.add(DEFAULT_OPUS);
  return [...found].sort();
}

/** The models a reader may run on, best first: strong for behaviour and security, the middle one for mechanical changes. */
const STRONG = [DEFAULT_OPUS, 'claude-opus-5-5'];
const READERS: Record<ReviewRow['class'], readonly string[]> = {
  quick: ['claude-sonnet-5-5', ...STRONG],
  design: STRONG,
  security: STRONG,
};

/** The reader's model and why it: never one that built the PR; null when no model of its strength is left. */
export function readerFor(
  kind: ReviewRow['class'],
  builders: readonly string[],
): { model: string; why: string } | null {
  const model = READERS[kind].find((m) => !builders.includes(m));
  const tier = kind === 'quick' ? 'middle' : 'strong';
  return model
    ? { model, why: `${kind} change: ${tier} model, Claude subscription; built by ${builders.join(', ')}` }
    : null;
}
