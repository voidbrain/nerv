/**
 * F-260-T01: how many check jobs wait for a runner on GitHub, across the coding repositories, which share the account's
 * runners. One GraphQL call reads them all (the queued check runs of the open PRs' heads and of main's newest commits);
 * job by job, the same count takes a REST call for every unfinished run. Plain TypeScript.
 */
import { ghLater, type GhRun } from './released-prerequisites.ts';

/** A queue starts no new step while more check jobs than this wait (config.json queueWaitingChecksLimit). */
export const WAITING_CHECKS_LIMIT = 20;
/** Once held, the queues start again at this share of the limit, so a count around it does not start and stop them. */
export const RESUME_SHARE = 0.75;

const FRESH_MS = 3 * 60_000;
const KEPT_MS = 10 * 60_000;

interface Commit {
  oid: string;
  checkSuites: { nodes: { checkRuns: { totalCount: number } }[] };
}
interface Repository {
  pullRequests: { nodes: { commits: { nodes: { commit: Commit }[] } }[] };
  defaultBranchRef: { target: { history: { nodes: Commit[] } } } | null;
}
interface Answer {
  data: Record<string, Repository | null> | null;
  errors?: { type?: string }[];
}

const query = (repos: readonly string[]) =>
  `query{${repos
    .map(
      (name, i) =>
        `r${i}:repository(owner:"voidbrain",name:${JSON.stringify(name)}){` +
        'pullRequests(states:OPEN,first:30,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{commits(last:1){nodes{commit{...c}}}}} ' +
        'defaultBranchRef{target{...on Commit{history(first:3){nodes{...c}}}}}}',
    )
    .join(' ')}} ` +
  'fragment c on Commit{oid checkSuites(first:6){nodes{checkRuns(first:1,filterBy:{status:QUEUED}){totalCount}}}}';

function waitingIn(answer: Answer): number {
  const commits = new Map<string, number>();
  for (const r of Object.values(answer.data!))
    for (const c of [
      ...(r?.pullRequests.nodes.flatMap((p) => p.commits.nodes.map((n) => n.commit)) ?? []),
      ...(r?.defaultBranchRef?.target.history.nodes ?? []),
    ])
      commits.set(
        c.oid,
        c.checkSuites.nodes.reduce((n, s) => n + s.checkRuns.totalCount, 0),
      );
  return [...commits.values()].reduce((a, b) => a + b, 0);
}

async function countWaiting(repos: readonly string[], gh: GhRun): Promise<number> {
  try {
    return waitingIn(JSON.parse(await gh(['api', 'graphql', '-f', `query=${query(repos)}`])) as Answer);
  } catch (e) {
    const { stdout, stderr, message } = e as { stdout?: string; stderr?: string; message: string };
    // gh fails on any error but prints the answer: a coding repository that is not on GitHub has nothing waiting there.
    if (stdout) {
      const answer = JSON.parse(stdout) as Answer;
      if (answer.data && answer.errors?.every((x) => x.type === 'NOT_FOUND')) return waitingIn(answer);
    }
    throw new Error((stderr || message).split('\n')[0]!.slice(0, 120));
  }
}

/** Reads the count at most every 3 minutes, for all queues; one per service. */
export class WaitingChecks {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private asked = -Infinity;
  private last: { count: number; at: number } | undefined;
  private failed: unknown;

  constructor(gh: GhRun = ghLater, now: () => number = Date.now) {
    this.gh = gh;
    this.now = now;
  }

  /** The check jobs that wait in `repos`: when GitHub does not answer, the last count for 10 minutes; then it rejects. */
  async read(repos: readonly string[]): Promise<number> {
    if (this.now() - this.asked >= FRESH_MS) {
      this.asked = this.now();
      try {
        this.last = { count: await countWaiting(repos, this.gh), at: this.asked };
      } catch (e) {
        this.failed = e;
      }
    }
    if (this.last && this.now() - this.last.at < KEPT_MS) return this.last.count;
    throw this.failed;
  }
}
