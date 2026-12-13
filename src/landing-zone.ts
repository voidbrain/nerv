/**
 * F-191-T03: the batch river's Landing zone. Each repository's merge trains (the train/<numbers> branches the Harness
 * lander opens) are read through gh: an open train is landing, one merged in the last day moved to the past. Each
 * names its PRs, its checks in words and each failed check with the link that opens its run. Plain TypeScript.
 */
import { failedChecks } from './lander.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { parsePrState, PR_VIEW_FIELDS, type PrRepos } from './pr-state.ts';

export type LandingChecks = 'passed' | 'running' | 'failed' | 'waiting';

export interface LandingTrainView {
  repo: string;
  number: number;
  /** The PRs it carries, from its branch name. */
  members: number[];
  checks: LandingChecks;
  failed: { name: string; url: string }[];
  landed: boolean;
  mergedAt: string | null;
  /** When the train's PR was opened, the time it started landing. */
  startedAt: string | null;
  /** Each member PR, from the same list: its title and its own checks (null when the list does not hold it). */
  prs: LandingMemberView[];
}

export interface LandingMemberView {
  number: number;
  title: string | null;
  checks: LandingChecks | null;
  merged: boolean;
}

export type LandingZoneView = { state: 'ready'; trains: LandingTrainView[] } | { state: 'failed'; reason: string };

const TRAIN = /^train\/(\d+(?:-\d+)*)$/;
const DAY_MS = 24 * 60 * 60_000;
const CACHE_MS = 5 * 60_000;
/** A failed read is kept too, briefly, so a down gh is not asked again at every view. */
const FAILED_CACHE_MS = 60_000;
const WORD = { passed: 'passed', pending: 'running', failed: 'failed', none: 'waiting' } as const;

/** A repository's `gh pr list --json` answer to its trains: open ones, and merged ones of the last day. */
export function landingTrains(repo: string, list: unknown, now: number): LandingTrainView[] {
  if (!Array.isArray(list)) throw new Error('gh answered something that is not a list of pull requests');
  const trains: LandingTrainView[] = [];
  const byNumber = new Map(
    (list as Record<string, unknown>[]).flatMap((r) => (typeof r?.number === 'number' ? [[r.number, r] as const] : [])),
  );
  const member = (number: number): LandingMemberView => {
    const raw = byNumber.get(number);
    if (!raw) return { number, title: null, checks: null, merged: false };
    const pr = parsePrState(repo, number, raw);
    return {
      number,
      title: typeof raw.title === 'string' ? raw.title : null,
      checks: WORD[pr.checks],
      merged: pr.state === 'merged',
    };
  };
  for (const raw of list as Record<string, unknown>[]) {
    const branch = TRAIN.exec(String(raw?.headRefName ?? ''));
    if (!branch || typeof raw.number !== 'number') continue;
    const pr = parsePrState(repo, raw.number, raw);
    const mergedAt = typeof raw.mergedAt === 'string' ? raw.mergedAt : null;
    if (pr.state === 'closed' || (pr.state === 'merged' && !(mergedAt && now - Date.parse(mergedAt) < DAY_MS)))
      continue;
    const members = branch[1]!.split('-').map(Number);
    trains.push({
      repo,
      number: raw.number,
      members,
      checks: WORD[pr.checks],
      failed: failedChecks(pr, raw),
      landed: pr.state === 'merged',
      mergedAt,
      startedAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
      prs: members.map(member),
    });
  }
  return trains.sort((a, b) => a.number - b.number);
}

/** Reads the trains of every solution repository in the coding allowlist, the whole answer kept 5 minutes. */
/** gh off the service's event loop. */
const ghListAsync = async (args: string[]): Promise<string> =>
  (await promisify(execFile)('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;

export class LandingZoneReader {
  private kept?: { at: number; view: LandingZoneView };
  private readonly run: (args: string[]) => string | Promise<string>;
  private readonly now: () => number;
  constructor(run: (args: string[]) => string | Promise<string> = ghListAsync, now: () => number = Date.now) {
    this.run = run;
    this.now = now;
  }

  async read(repos: PrRepos): Promise<LandingZoneView> {
    const now = this.now();
    if (this.kept && now - this.kept.at < (this.kept.view.state === 'ready' ? CACHE_MS : FAILED_CACHE_MS))
      return this.kept.view;
    let solution: readonly string[];
    try {
      solution = await repos.solution();
    } catch (e) {
      const why = e instanceof Error ? e.message : 'no answer';
      return this.keep(now, {
        state: 'failed',
        reason: `The solution's repositories cannot be read: ${why}`.slice(0, 300),
      });
    }
    const trains: LandingTrainView[] = [];
    for (const repo of repos.allowlist().filter((r) => solution.includes(r))) {
      try {
        const out = await this.run([
          'pr',
          'list',
          '--repo',
          `voidbrain/${repo}`,
          '--state',
          'all',
          '--limit',
          '30',
          '--json',
          `number,title,createdAt,mergedAt,${PR_VIEW_FIELDS}`,
        ]);
        trains.push(...landingTrains(repo, JSON.parse(out), now));
      } catch (e) {
        const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        return this.keep(now, { state: 'failed', reason: `gh failed for ${repo}: ${first.slice(0, 200)}` });
      }
    }
    return this.keep(now, { state: 'ready', trains });
  }

  private keep(at: number, view: LandingZoneView): LandingZoneView {
    this.kept = { at, view };
    return view;
  }
}
