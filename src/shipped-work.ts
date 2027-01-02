/**
 * B-445-T07: the merged work of a repository, read before a freeze so a step a merged PR already names is frozen as a
 * short verify-and-close check (B-445-T02, `shippedSteps`). Main is ruleset-protected, so every main commit lands
 * through a PR: the merged PRs (title, head branch and commit headlines, newest first) stand for main's commits. A PR that changes
 * only docs/ ships nothing (records). Read through the GitHub CLI, all repositories at once under one
 * deadline; a read is kept for ten minutes, a failed one for two. B-445-T05: the open PRs too (title and head branch),
 * read the same way, so a freeze leaves out a step an open PR names. Plain TypeScript.
 */
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';
import type { ShippedWork } from './queues.ts';

interface MergedPr {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  files: { path: string }[];
  /** How many files it changes; `files` holds at most the first 100, by path. */
  changedFiles?: number;
  /** B-467-T08: a merged PR's commit headlines, at most the first 100 of `commitCount`. */
  commits?: string[];
  commitCount?: number;
}

const STALE_MS = 10 * 60_000;
/** B-445 review of #2011: a failed read is kept this long, so the next freeze does not wait on it again. */
const FAILED_MS = 2 * 60_000;
/** One deadline for all repositories, read at once (the merged list takes 2 to 3 s): under B-441-T09's 10 s answer deadline. */
const DEADLINE_MS = 6_000;

/** The merged list always has more: the newest are read. B-516-T04: every open PR counts, so far more are read. */
const LIST_LIMIT = { merged: 50, open: 200 };

/** `cut`: B-516-T04, the list had more PRs than this; those read are in the sources. */
export interface UnreadWork {
  repo: string;
  why: string;
  cut?: number;
}

const STEP_FILE = /^docs\/work\/tasks\/([^/]+)\.json$/;

/**
 * B-516-T06: what an open PR's files say of the steps: `ids`, the steps whose own file it changes beside something
 * outside docs/ (a PR that only records a step does not do it), and `readTo`, when GitHub cut the list, the last path in
 * it. The list comes by path, so only what sorts after that is unknown; one in another order leaves everything unknown.
 */
function stepFiles({ files, changedFiles = 0 }: MergedPr): { ids: string[]; readTo?: string } {
  const paths = files.map((f) => f.path);
  const cut = changedFiles > paths.length;
  const readTo = paths.every((p, i) => i === 0 || paths[i - 1]! < p) ? (paths.at(-1) ?? '') : '';
  const code = cut || paths.some((p) => !p.startsWith('docs/'));
  return {
    ids: code ? paths.flatMap((p) => STEP_FILE.exec(p)?.[1] ?? []) : [],
    ...(cut ? { readTo } : {}),
  };
}

/**
 * B-467-T08: a line that only records: a docs or records commit, one that says it names a PR, or one that after its
 * step only records, notes, marks, plans or skips. It is no work of the step it names, so it never makes the step a check.
 */
const RECORD_LINE =
  /^\s*(?:[-*]\s*)?(?:(?:docs|records)(?:\([^)]*\))?!?:|.*\bnames?\s+PR\s*#?\d+|[A-Z]-\d{3}[^:]*:\s*(?:records?|notes?|marks?|plans?|skip(?:s|ped)?)\b)/i;
const workLines = (lines: readonly string[]): string => lines.filter((line) => !RECORD_LINE.test(line)).join('\n');

/**
 * What a merged PR built: its title, branch and commit headlines. Its body is prose that also names the steps it skipped
 * or that wait on it, so it is read only when the commits were not all read.
 */
function mergedText({ title, headRefName, body, commits, commitCount = 0 }: MergedPr): string {
  const whole = commits !== undefined && commitCount <= commits.length;
  return workLines([title, headRefName, ...(commits ?? []), ...(whole ? [] : body.split('\n'))]);
}

/** `gh pr list` cannot give the commits of 50 PRs (GitHub's node limit), so the merged list is asked for by query. */
const MERGED_QUERY = `query($repo:String!,$limit:Int!){repository(owner:"voidbrain",name:$repo){pullRequests(states:MERGED,first:$limit,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number title body headRefName changedFiles files(first:100){nodes{path}} commits(first:100){totalCount nodes{commit{messageHeadline}}}}}}}`;
const MERGED_JQ =
  '[.data.repository.pullRequests.nodes[]|{number,title,body,headRefName,changedFiles,files:[.files.nodes[]?|{path}],commits:[.commits.nodes[].commit.messageHeadline],commitCount:.commits.totalCount}]';

const listArgs = (state: State, repo: string, limit: number): string[] =>
  state === 'merged'
    ? ['api', 'graphql', '-f', `query=${MERGED_QUERY}`, '-f', `repo=${repo}`, '-F', `limit=${limit}`, '--jq', MERGED_JQ]
    : [
        'pr',
        'list',
        '--repo',
        `voidbrain/${repo}`,
        '--state',
        state,
        '--json',
        'number,title,body,headRefName,files,changedFiles',
        '--limit',
        // One more than is kept, so a list of exactly the limit is not called cut.
        String(limit + 1),
      ];

/** B-516-T06: the first open PR whose cut file list may leave out the own file of `step` (repo:ID). */
export function filesUnread(step: string, sources: readonly ShippedWork[]): ShippedWork | undefined {
  const [repo, id] = [step.slice(0, step.indexOf(':')), step.slice(step.indexOf(':') + 1)];
  return sources.find((s) => s.repo === repo && s.readTo !== undefined && s.readTo < `docs/work/tasks/${id}.json`);
}

type Read = { ok: true; list: ShippedWork[]; cut?: number } | { ok: false; why: string };
type State = 'merged' | 'open';

/** Reads each repository's recently merged PRs; one per service, so its reads are kept across freezes. */
export class ShippedReader {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private readonly deadlineMs: number;
  private readonly docsToo: boolean;
  private readonly kept = new Map<string, Read & { at: number }>();
  private readonly pending = new Map<string, Promise<Read>>();

  /** `docsToo`: B-516-T01, a PR that changes only docs/ counts whoever opened it (the check before a start). */
  constructor(
    gh: GhRun = ghLaterAs('merged work'),
    { now = Date.now, deadlineMs = DEADLINE_MS, docsToo = false } = {},
  ) {
    this.gh = gh;
    this.now = now;
    this.deadlineMs = deadlineMs;
    this.docsToo = docsToo;
  }

  /**
   * The merged work of `repos`, and the repositories it could not read, each with the reason. All are read at once;
   * one that has not answered by the deadline is unread this time, and its answer, when it comes, is kept.
   */
  read(repos: readonly string[]): Promise<{ sources: ShippedWork[]; unread: UnreadWork[] }> {
    return this.readAll('merged', repos);
  }

  /**
   * B-445-T05: the open PRs of `repos` as `read` gives merged ones, by title and head branch (a branch is lower case:
   * its words are read upper case, so b-001-t02 names B-001-T02); a PR that changes only docs/ (records) names nothing,
   * unless a coding job opened it (B-516-T01: a docs step's work is its docs). B-516-T06: a PR also names the steps
   * whose own file it changes beside code, whatever its title.
   */
  readOpen(repos: readonly string[]): Promise<{ sources: ShippedWork[]; unread: UnreadWork[] }> {
    return this.readAll('open', repos);
  }

  private async readAll(
    state: State,
    repos: readonly string[],
  ): Promise<{ sources: ShippedWork[]; unread: UnreadWork[] }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Read>((done) => {
      timer = setTimeout(
        () => done({ ok: false, why: `GitHub did not answer within ${this.deadlineMs / 1000} s` }),
        this.deadlineMs,
      );
    });
    try {
      const reads = await Promise.all(repos.map((repo) => Promise.race([this.readOne(state, repo), late])));
      const sources: ShippedWork[] = [];
      const unread: UnreadWork[] = [];
      reads.forEach((r, i) => {
        const repo = repos[i]!;
        if (!r.ok) return void unread.push({ repo, why: r.why });
        sources.push(...r.list);
        if (r.cut) unread.push({ repo, why: `the list was cut at ${r.cut}`, cut: r.cut });
      });
      return { sources, unread };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * All files of a PR whose list GitHub cut, page by page; the cut list stays when they cannot be read whole in half the
   * deadline, so that a slow PR never leaves the whole repository unread.
   */
  private async readFiles(repo: string, pr: MergedPr): Promise<void> {
    if ((pr.changedFiles ?? 0) <= pr.files.length) return;
    const pages = `repos/voidbrain/${repo}/pulls/${pr.number}/files?per_page=100`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((done) => (timer = setTimeout(() => done(''), this.deadlineMs / 2)));
    const read = this.gh(['api', '--paginate', pages, '--jq', '.[].filename']).catch(() => '');
    const said = await Promise.race([read, late]).finally(() => clearTimeout(timer));
    const paths = said.split('\n').filter(Boolean);
    if (paths.length >= pr.changedFiles!) pr.files = paths.map((path) => ({ path }));
  }

  private readOne(state: State, repo: string): Promise<Read> {
    const key = `${state}:${repo}`;
    const kept = this.kept.get(key);
    if (kept && this.now() - kept.at < (kept.ok ? STALE_MS : FAILED_MS)) return Promise.resolve(kept);
    const running = this.pending.get(key);
    if (running) return running;
    const limit = LIST_LIMIT[state];
    const read = (async (): Promise<Read> => {
      try {
        const prs = JSON.parse(await this.gh(listArgs(state, repo, limit))) as MergedPr[];
        const kept = prs.slice(0, limit);
        if (state === 'open') await Promise.all(kept.map((pr) => this.readFiles(repo, pr)));
        const list = kept
          .filter(
            (pr) =>
              this.docsToo ||
              pr.files.some((f) => !f.path.startsWith('docs/')) ||
              (state === 'open' && (pr.headRefName.startsWith('coding/') || (pr.changedFiles ?? 0) > pr.files.length)),
          )
          .map((pr) => {
            const ref = `PR #${pr.number}`;
            if (state === 'merged') return { repo, ref, text: mergedText(pr) };
            const { ids, readTo } = stepFiles(pr);
            const text = [pr.title, pr.headRefName.toUpperCase(), ...ids].join('\n');
            return { repo, ref, text, ...(readTo === undefined ? {} : { readTo }) };
          });
        return { ok: true, list, ...(prs.length > limit ? { cut: limit } : {}) };
      } catch (e) {
        const why = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        return { ok: false, why: why.slice(0, 120) };
      }
    })().then((r) => {
      this.kept.set(key, { ...r, at: this.now() });
      this.pending.delete(key);
      return r;
    });
    this.pending.set(key, read);
    return read;
  }
}

/** What a freeze could not read of GitHub, in words for its note; `openPrs`: the steps an open PR names. */
export function unreadNotes(
  ready: readonly string[],
  openPrs: ReadonlyMap<string, number>,
  unread: readonly UnreadWork[],
  open: { sources: readonly ShippedWork[]; unread: readonly UnreadWork[] },
): string[] {
  const cutFiles = new Set(
    ready.filter((step) => !openPrs.has(step)).flatMap((step) => filesUnread(step, open.sources) ?? []),
  );
  return [
    ...[...cutFiles].map(
      (pr) => ` ${pr.ref} of ${pr.repo} changes more files than GitHub lists: some steps were not checked against it.`,
    ),
    ...unread.map((u) => ` The merged work of ${u.repo} could not be read (${u.why}): its steps go in as normal jobs.`),
    ...open.unread.map((u) =>
      u.cut
        ? ` The open PR list of ${u.repo} was cut at ${u.cut}: its steps were not checked against the PRs after them.`
        : ` The open PRs of ${u.repo} could not be read (${u.why}): its steps were not checked against them.`,
    ),
  ];
}
