/**
 * F-260-T01: how many check jobs wait for a runner on GitHub, across the coding repositories, which share the account's
 * runners: the queued check runs of the open PRs' heads and of main's newest commits. GraphQL reads two repositories a
 * call (ten in one call go over GitHub's resource limit); job by job, the same count takes a REST call for every
 * unfinished run. Plain TypeScript.
 */
import { githubLimit, refusedForLimit } from './github-limit.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';

/** A queue starts no new step while more check jobs than this wait (config.json queueWaitingChecksLimit). Owner 2026-12-22. */
export const WAITING_CHECKS_LIMIT = 40;
/** Once held, the queues start again at this share of the limit, so a count around it does not start and stop them. */
export const RESUME_SHARE = 0.75;
/** A hold this long is said once: a runner that never comes would stop every queue. */
export const BUSY_SAID_AFTER_MS = 60 * 60_000;
/** When no queue waited for this long, the next wait is a new hold. */
export const BUSY_GAP_MS = 10 * 60_000;

const FRESH_MS = 3 * 60_000;
const KEPT_MS = 10 * 60_000;
/** GitHub's request limit renews within an hour. */
const LIMIT_MS = 60 * 60_000;
const PART = 2;
/** Open PRs a page: GitHub's price goes by what a question may open, and few repositories have more (B-516-T16). */
const PAGE = 10;

/** The check jobs that wait; when the oldest run that has one began (GitHub gives a queued job no time of its own). */
export interface Waiting {
  count: number;
  oldest: number | null;
  /** The repositories not in the count: GitHub did not answer for them for 10 minutes. */
  unread: string[];
  /** B-516-T16: the count is an old one, since GitHub's request limit is used up: when it was read, when that renews. */
  kept?: { at: number; renews: number | null };
}

interface Commit {
  oid: string;
  checkSuites: { nodes: { createdAt: string; checkRuns: { totalCount: number } }[] };
}
interface Repository {
  pullRequests: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: { commits: { nodes: { commit: Commit }[] } }[];
  };
  defaultBranchRef?: { target: { history: { nodes: Commit[] } } } | null;
}
type Data = Record<string, Repository | null>;
interface Answer {
  data: Data | null;
  errors?: { type?: string }[];
}
interface Page {
  name: string;
  after?: string | null;
}

const query = (pages: readonly Page[]) =>
  `query{${pages
    .map(
      ({ name, after }, i) =>
        `r${i}:repository(owner:"voidbrain",name:${JSON.stringify(name)}){` +
        `pullRequests(states:OPEN,first:${PAGE},${after ? `after:${JSON.stringify(after)},` : ''}orderBy:{field:CREATED_AT,direction:DESC})` +
        '{pageInfo{hasNextPage endCursor} nodes{commits(last:1){nodes{commit{...c}}}}}' +
        (after ? '}' : ' defaultBranchRef{target{...on Commit{history(first:3){nodes{...c}}}}}}'),
    )
    .join(' ')}} ` +
  'fragment c on Commit{oid checkSuites(first:6){nodes{createdAt checkRuns(first:1,filterBy:{status:QUEUED}){totalCount}}}}';

async function ask(pages: readonly Page[], gh: GhRun): Promise<Data> {
  try {
    return (JSON.parse(await gh(['api', 'graphql', '-f', `query=${query(pages)}`])) as Answer).data!;
  } catch (e) {
    const { stdout, stderr, message } = e as { stdout?: string; stderr?: string; message: string };
    // gh fails on any error but prints the answer: a coding repository that is not on GitHub has nothing waiting there.
    if (stdout) {
      const answer = JSON.parse(stdout) as Answer;
      if (answer.data && answer.errors?.every((x) => x.type === 'NOT_FOUND')) return answer.data;
    }
    throw new Error((stderr || message).split('\n')[0]!.slice(0, 120));
  }
}

async function countWaiting(repos: readonly string[], gh: GhRun): Promise<Omit<Waiting, 'unread'>> {
  const commits = new Map<string, Commit>();
  let pages: Page[] = repos.map((name) => ({ name }));
  while (pages.length) {
    const data = await ask(pages, gh);
    pages = pages.flatMap(({ name }, i) => {
      const r = data[`r${i}`];
      if (!r) return [];
      for (const c of [
        ...r.pullRequests.nodes.flatMap((p) => p.commits.nodes.map((n) => n.commit)),
        ...(r.defaultBranchRef?.target.history.nodes ?? []),
      ])
        commits.set(c.oid, c);
      const { hasNextPage, endCursor } = r.pullRequests.pageInfo;
      return hasNextPage ? [{ name, after: endCursor }] : [];
    });
  }
  const suites = [...commits.values()].flatMap((c) => c.checkSuites.nodes).filter((s) => s.checkRuns.totalCount > 0);
  return {
    count: suites.reduce((n, s) => n + s.checkRuns.totalCount, 0),
    oldest: suites.length ? Math.min(...suites.map((s) => Date.parse(s.createdAt))) : null,
  };
}

/** Reads the count at most every 3 minutes, for all queues; one per service. */
export class WaitingChecks {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private asked = -Infinity;
  /** Each part's last good count, by its repositories. */
  private readonly last = new Map<string, Omit<Waiting, 'unread'> & { at: number }>();
  private failed: unknown;
  private readonly renews: () => Promise<number | null>;
  /**
   * B-516-T16: GitHub refused a read for its request limit: when that renews, if it says, and until when the last counts
   * hold (an hour at most when it does not say), even when a later read fails for another reason.
   */
  private refused: { renews: number | null; until: number } | null = null;

  constructor(
    gh: GhRun = githubLimit.heard(ghLaterAs('Actions waiting')),
    now: () => number = Date.now,
    renews = () => githubLimit.renews(),
  ) {
    this.gh = gh;
    this.renews = renews;
    this.now = now;
  }

  /**
   * The check jobs that wait in `repos`. A part GitHub does not answer for keeps its last count for 10 minutes, then
   * its repositories are `unread`; one it refuses for its request limit keeps it until GitHub answers again (B-516-T16).
   * With every part unread, it rejects.
   */
  async read(repos: readonly string[]): Promise<Waiting> {
    const parts: string[][] = [];
    for (let i = 0; i < repos.length; i += PART) parts.push(repos.slice(i, i + PART));
    if (this.now() - this.asked >= FRESH_MS) {
      const at = (this.asked = this.now());
      let refused = false;
      let failed = false;
      await Promise.all(
        parts.map((part) =>
          countWaiting(part, this.gh).then(
            (count) => void this.last.set(part.join(), { ...count, at }),
            (e: unknown) => {
              this.failed = e;
              failed = true;
              refused ||= refusedForLimit(e);
            },
          ),
        ),
      );
      if (refused) {
        const renews = await this.renews();
        this.refused = { renews, until: renews ?? at + LIMIT_MS };
      } else if (!failed || (this.refused && this.refused.until <= at)) this.refused = null;
    }
    const total: Waiting = { count: 0, oldest: null, unread: [] };
    for (const part of parts) {
      const last = this.last.get(part.join());
      if (!last || (!this.refused && this.now() - last.at >= KEPT_MS)) {
        total.unread.push(...part);
        continue;
      }
      if (this.refused && last.at < this.asked)
        total.kept = { at: Math.min(last.at, total.kept?.at ?? Infinity), renews: this.refused.renews };
      total.count += last.count;
      if (last.oldest !== null) total.oldest = Math.min(last.oldest, total.oldest ?? Infinity);
    }
    if (repos.length && total.unread.length === repos.length) throw this.failed;
    return total;
  }
}
