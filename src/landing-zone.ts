/**
 * F-191-T03: the batch river's Landing zone. Each repository's merge trains (the train/<numbers> branches the Harness
 * lander opens) are read through gh: an open train is landing, one merged in the last day moved to the past. Each
 * names its PRs, its checks in words and each failed check with the link that opens its run. Plain TypeScript.
 */
import { failedChecks } from './lander.ts';
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { parsePrState, PR_VIEW_FIELDS, type PrRepos } from './pr-state.ts';

export type LandingChecks = 'passed' | 'running' | 'failed' | 'waiting';

export interface LandingTrainView {
  repo: string;
  /** The train's PR; B-368-T02: null for a lander still waiting for its PRs' checks, before any train branch. */
  number: number | null;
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

/** B-368-T02: the PRs a running lander holds, and since when. */
export interface LanderHold {
  prs: number[];
  since: string;
}

/**
 * B-368-T02: the lander holding a repository, whoever started it (a session's merge-when-green or NERV's own), from the
 * tool's lock (F-141-T01: `{pid, prs}` in merge-when-green/<owner>@<repo>.lock under $XDG_CACHE_HOME, or ~/.cache);
 * null when there is none or its process ended.
 */
export function heldLanding(repo: string, env: NodeJS.ProcessEnv = process.env): LanderHold | null {
  const file = join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'merge-when-green', `voidbrain@${repo}.lock`);
  try {
    const lock = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; prs?: unknown };
    if (!Number.isInteger(lock.pid) || !Array.isArray(lock.prs)) return null;
    process.kill(lock.pid as number, 0);
    const prs = lock.prs.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    return { prs, since: statSync(file).mtime.toISOString() };
  } catch {
    return null;
  }
}

/**
 * A repository's `gh pr list --json` answer to its trains: open ones, and merged ones of the last day; B-368-T02: and
 * first, the PRs a running lander holds that no open train carries yet.
 */
export function landingTrains(
  repo: string,
  list: unknown,
  now: number,
  held: LanderHold | null = null,
): LandingTrainView[] {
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
  trains.sort((a, b) => a.number! - b.number!);
  const carried = new Set(trains.filter((t) => !t.landed).flatMap((t) => t.members));
  const members = (held?.prs ?? []).filter((n) => !carried.has(n));
  if (!members.length) return trains;
  const prs = members.map(member);
  const has = (c: LandingChecks) => prs.some((p) => p.checks === c);
  const checks = has('failed')
    ? 'failed'
    : has('running')
      ? 'running'
      : prs.every((p) => p.checks === 'passed')
        ? 'passed'
        : 'waiting';
  return [
    {
      repo,
      number: null,
      members,
      checks,
      failed: [],
      landed: false,
      mergedAt: null,
      startedAt: held!.since,
      prs,
    },
    ...trains,
  ];
}

/** Reads the trains of every solution repository in the coding allowlist, the whole answer kept 5 minutes. */
/** gh off the service's event loop. */
const ghListAsync = async (args: string[]): Promise<string> =>
  (await promisify(execFile)('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;

export class LandingZoneReader {
  /** B-368-T02: the gh lists are kept, not the trains: the running landers are read at every view. */
  private kept?: { at: number; view: { state: 'ready'; lists: [string, unknown][] } | LandingZoneView };
  private readonly run: (args: string[]) => string | Promise<string>;
  private readonly now: () => number;
  private readonly held: (repo: string) => LanderHold | null;
  constructor(
    run: (args: string[]) => string | Promise<string> = ghListAsync,
    now: () => number = Date.now,
    held: (repo: string) => LanderHold | null = heldLanding,
  ) {
    this.run = run;
    this.now = now;
    this.held = held;
  }

  async read(repos: PrRepos): Promise<LandingZoneView> {
    const now = this.now();
    const fresh =
      this.kept && now - this.kept.at < (this.kept.view.state === 'ready' ? CACHE_MS : FAILED_CACHE_MS)
        ? this.kept.view
        : await this.readLists(repos, now);
    if (!('lists' in fresh)) return fresh;
    return {
      state: 'ready',
      trains: fresh.lists.flatMap(([repo, list]) => landingTrains(repo, list, now, this.held(repo))),
    };
  }

  private async readLists(repos: PrRepos, now: number) {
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
    const lists: [string, unknown][] = [];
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
        const list: unknown = JSON.parse(out);
        landingTrains(repo, list, now);
        lists.push([repo, list]);
      } catch (e) {
        const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        return this.keep(now, { state: 'failed', reason: `gh failed for ${repo}: ${first.slice(0, 200)}` });
      }
    }
    return this.keep(now, { state: 'ready', lists });
  }

  private keep<V extends NonNullable<LandingZoneReader['kept']>['view']>(at: number, view: V): V {
    this.kept = { at, view };
    return view;
  }
}
