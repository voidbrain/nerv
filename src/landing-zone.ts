/**
 * F-191-T03: the batch river's Landing zone. Each repository's merge trains (the train/<numbers> branches the Harness
 * lander opens) are read through gh: an open train is landing, one merged in the last day moved to the past. Each
 * names its PRs, its checks in words and each failed check with the link that opens its run. Plain TypeScript.
 */
import { githubLimit, refusedForLimit } from './github-limit.ts';
import { approvedBeforeMerges } from './queue-land.ts';
import { sameChange } from './same-change.ts';
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { NoRoom, PrRows, readPrs } from './pr-rows.ts';
import { failedChecks, parsePrState, type PrRepos } from './pr-state.ts';
import type { ReviewClass } from './review-class.ts';
import { prLandings, TRAIN, type PrLanding } from './step-landing.ts';

export type LandingChecks = 'passed' | 'running' | 'failed' | 'waiting';

export interface LandingTrainView {
  repo: string;
  /** The train's PR; B-368-T02: null for a lander still waiting for its PRs' checks, before any train branch. */
  number: number | null;
  /** The PRs it carries, from its branch name. */
  members: number[];
  checks: LandingChecks;
  /** Its failed checks; F-238-T12: with the first failed test, when the job's log names one. */
  failed: { name: string; url: string; test?: string }[];
  landed: boolean;
  mergedAt: string | null;
  /** When the train's PR was opened, the time it started landing. */
  startedAt: string | null;
  /** Each member PR, from the same list: its title and its own checks (null when the list does not hold it). */
  prs: LandingMemberView[];
  /** F-191-T13: the train PR's CI jobs, each with its state in words (a lander before its train has none). */
  jobs?: LandingJobView[];
  /** F-191-T13: the reruns of the train's workflow runs so far (open trains). */
  reruns?: number;
  /** F-191-T13: NERV's own landing (the landings table of F-191-T07), before a lander holds its repository. */
  nerv?: boolean;
}

export type LandingJobState = 'queued' | 'running' | 'passed' | 'failed' | 'rerun' | 'cancelled';

export interface LandingJobView {
  name: string;
  state: LandingJobState;
  /** The run a failed job opens; '' otherwise. */
  url: string;
}

/** F-191-T13: a row of NERV's landings table, as the Landing zone reads it. */
export interface OwnLanding {
  repo: string;
  pr: number;
  state: string;
  requested: string;
  updated: string;
}

/** F-191-T13: NERV's landings waiting or running; none before the table. */
export function readOwnLandings(db: DatabaseSync | null): OwnLanding[] {
  if (!db) return [];
  try {
    return db
      .prepare(
        "SELECT repo, pr, state, requested, updated FROM landings WHERE state IN ('waiting','running') ORDER BY id",
      )
      .all() as unknown as OwnLanding[];
  } catch {
    return [];
  }
}

/**
 * F-240-T05: every row of NERV's landings table (id, repo, PR, state), for the verify trigger: none before the table,
 * null when they could not be read, which is not the same.
 */
export function readLandingRows(
  db: DatabaseSync | null,
): { id: number; repo: string; pr: number; state: string }[] | null {
  if (!db) return null;
  try {
    return db.prepare('SELECT id, repo, pr, state FROM landings ORDER BY id').all() as unknown as {
      id: number;
      repo: string;
      pr: number;
      state: string;
    }[];
  } catch (e) {
    return /no such table/.test(String(e)) ? [] : null;
  }
}

export interface LandingMemberView {
  number: number;
  title: string | null;
  checks: LandingChecks | null;
  merged: boolean;
}

export interface OpenPrBranch {
  repo: string;
  number: number;
  branch: string;
}

/** The branch of each open PR in a repository's gh list; a fork's branch is not the repository's own. */
export function openPrBranches(repo: string, list: unknown): OpenPrBranch[] {
  return ((Array.isArray(list) ? list : []) as (Record<string, unknown> | null)[]).flatMap((r) => {
    const { number, headRefName: branch } = r ?? {};
    const open = String(r?.state ?? '').toUpperCase() === 'OPEN' && r?.isCrossRepository !== true;
    return open && typeof number === 'number' && typeof branch === 'string' ? [{ repo, number, branch }] : [];
  });
}

export type LandingZoneView =
  | {
      state: 'ready';
      trains: LandingTrainView[];
      /** F-238-T01: every PR of the lists read, with its status, checks and train, for the queue steps' landing. */
      prs: PrLanding[];
      /** F-174-T08: the branch of each open PR of the repository itself, for the Git graph. */
      branches?: OpenPrBranch[];
      /** F-238-T04: each repository's running lander with the PRs it holds, in a train or not yet. */
      landers?: { repo: string; prs: number[] }[];
    }
  | { state: 'failed'; reason: string };

/** A repository's gh PR list, and each open train's latest run attempt by workflow (F-191-T13). */
type RepoList = [repo: string, list: unknown, runs: Record<number, Record<string, number>>];
const DAY_MS = 24 * 60 * 60_000;
const CACHE_MS = 5 * 60_000;
/** A failed read is kept too, briefly, so a down gh is not asked again at every view. */
const FAILED_CACHE_MS = 60_000;
const WORD = { passed: 'passed', pending: 'running', failed: 'failed', none: 'waiting' } as const;

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR', 'STALE']);
const PASSED = new Set(['SUCCESS', 'NEUTRAL']);

/**
 * F-191-T13: a train PR's CI jobs from its statusCheckRollup, each by name with its state in words; a skipped job did
 * not run and is left out. `attempts` is each workflow's latest run attempt (`gh run list`): a job queued or running
 * in a workflow past its first attempt is a rerun, and the reruns are the attempts past the first.
 */
export function trainJobs(
  raw: unknown,
  attempts: Readonly<Record<string, number>>,
): { jobs: LandingJobView[]; reruns: number } {
  const rollup = (raw as { statusCheckRollup?: unknown } | null)?.statusCheckRollup;
  const jobs: LandingJobView[] = [];
  for (const c of Array.isArray(rollup) ? (rollup as Record<string, unknown>[]) : []) {
    if (!c) continue;
    const name = String(c.name ?? c.context ?? '');
    const result = String(c.conclusion || c.state || '').toUpperCase();
    const status = String(c.status ?? '').toUpperCase();
    if (!name || result === 'SKIPPED') continue;
    const done = status === 'COMPLETED' || (!status && result !== 'PENDING' && result !== 'EXPECTED');
    const again = (attempts[String(c.workflowName ?? '')] ?? 1) > 1;
    const state: LandingJobState = !done
      ? again
        ? 'rerun'
        : status === 'IN_PROGRESS'
          ? 'running'
          : 'queued'
      : result === 'CANCELLED'
        ? 'cancelled'
        : FAILED.has(result)
          ? 'failed'
          : PASSED.has(result)
            ? 'passed'
            : 'queued';
    const link = String(c.detailsUrl ?? c.targetUrl ?? '');
    jobs.push({ name, state, url: state === 'failed' && /^https:\/\/\S+$/.test(link) ? link : '' });
  }
  const reruns = Object.values(attempts).reduce((n, a) => n + Math.max(0, a - 1), 0);
  return { jobs, reruns };
}

/** The longest test name kept: with its check's name it fits the two lines of the River's tip. */
const TEST_NAME = 60;
/** How much of a log line is read: the patterns below take seconds on a line made of 100,000 spaces. */
const LOG_LINE = 1000;

/** A long line's start, up to a space, and to a quote still open (a quoted secret may have spaces): no piece of a secret. */
function lineStart(line: string): string {
  if (line.length <= LOG_LINE) return line;
  const start = line.slice(0, line.slice(0, LOG_LINE).search(/\s\S*$/) + 1);
  return start.split('"').length % 2 ? start : start.slice(0, start.lastIndexOf('"'));
}

/**
 * F-238-T12: the first failed test a job's log names (`gh run view --job N --log-failed`: job, step, time, line), as one
 * short plain line with its secrets hidden: under node's "failing tests:", a quiet report's "✖ name (file:line)", or a
 * TAP report's "not ok 3 - name". Null when it names none.
 */
export function failedTest(log: string): string | null {
  const lines = log
    .split('\n')
    .map((l) => l.replace(/^[^\t]*\t[^\t]*\t\S+ /, '').replace(/\u001b\[[\d;]*m/g, ''))
    .map(lineStart);
  const from = lines.findIndex((l) => /^✖ failing tests:/.test(l)) + 1;
  for (const line of lines.slice(from)) {
    const name = from
      ? /^\s*✖ (.+?)(?: \([\d.]+ms\))?\s*$/.exec(line)?.[1]
      : (/^\s*✖ (.+) \([^()]+:\d+\)\s*$/.exec(line)?.[1] ??
        /^\s*not ok \d+ - (?!.* # (?:TODO|SKIP)\b)(.+?)\s*$/i.exec(line)?.[1]);
    if (!name) continue;
    // Twice: a hidden character inside a secret keeps the first from seeing it.
    const said = redactOutput(
      redactOutput(name)
        .replace(/\p{Cf}/gu, '')
        .replace(/</g, '‹')
        .replace(/>/g, '›')
        .replace(/[\p{Cc}\s]+/gu, ' ')
        .trim(),
    );
    return said.length > TEST_NAME ? `${said.slice(0, TEST_NAME - 1).trimEnd()}…` : said || null;
  }
  return null;
}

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

/** gh off the service's event loop. */
const ghListAsync = githubLimit.heard(
  async (args) =>
    (
      await promisify(execFile)('gh', args, {
        encoding: 'utf8',
        env: gitCommandEnv(),
        timeout: 20_000,
        // F-241-T08: anyone can comment on a public PR, at length; past the default 1 MiB the whole read would fail.
        maxBuffer: 64 * 1024 * 1024,
      })
    ).stdout,
);

/**
 * Reads the trains of every solution repository in the coding allowlist, the whole answer kept 5 minutes; then only what
 * changed is read again (src/pr-rows.ts).
 */
export class LandingZoneReader {
  /** B-368-T02: the gh lists are kept, not the trains: the running landers are read at every view. */
  private kept?: { at: number; view: { state: 'ready'; lists: RepoList[] } | LandingZoneView };
  /** F-191-T13: NERV's own landings at the last gh read: when they change, the lists are read again at once. */
  private ownSeen = '';
  /** F-238-T05: the PRs read on their own, by repo#number: a row, or null for a read that failed. */
  private readonly viewed = new Map<string, { at: number; row: Record<string, unknown> | null }>();
  /** F-238-T12: the failed test of each open train's failed job, by the job's link: null when its log names none. */
  private readonly tests = new Map<string, string | null>();
  /** F-241-T05: whether a PR changes the same at its approved commit and at its head, by both commits: it never changes. */
  private readonly same = new Map<string, boolean>();
  private readonly run: (args: string[]) => string | Promise<string>;
  private readonly spare: () => Promise<boolean>;
  private readonly rows: PrRows;
  private readonly now: () => number;
  private readonly held: (repo: string) => LanderHold | null;
  private readonly own: () => OwnLanding[];
  private readonly classOf: (repo: string, pr: number) => ReviewClass | undefined;
  private readonly recorded: (repo: string, pr: number) => boolean;
  constructor(
    run: (args: string[]) => string | Promise<string> = ghListAsync,
    now: () => number = Date.now,
    held: (repo: string) => LanderHold | null = heldLanding,
    own: () => OwnLanding[] = () => [],
    classOf: (repo: string, pr: number) => ReviewClass | undefined = () => undefined,
    /** B-516-T16: whether GitHub's limit has room for a background read (src/github-limit.ts). */
    spare: () => Promise<boolean> = async () => run !== ghListAsync || githubLimit.spare(),
    /** B-472: whether NERV recorded an approval of the PR; a comment alone shows none. */
    recorded: (repo: string, pr: number) => boolean = () => true,
  ) {
    this.run = run;
    this.spare = spare;
    this.rows = new PrRows(run, spare, now);
    this.now = now;
    this.held = held;
    this.own = own;
    this.classOf = classOf;
    this.recorded = recorded;
  }

  /**
   * F-238-T05: each PR a shown batch names that its repository's newest 30 do not hold, read on its own (`gh pr view`).
   * A merged PR never changes and is kept; another is kept as long as the lists are, a failed read as long as a failed
   * list is (it then reads 'not known'). A PR no longer named is let go after a day.
   */
  private async namedRows(lists: readonly RepoList[], named: readonly { repo: string; pr: number }[], now: number) {
    const rows = new Map<string, Record<string, unknown>[]>();
    const read = new Set(lists.map(([repo]) => repo));
    const listed = new Set(
      lists.flatMap(([repo, list]) => (list as Record<string, unknown>[]).map((r) => `${repo}#${r?.number}`)),
    );
    const wanted = new Set<string>();
    for (const { repo, pr } of named) {
      const key = `${repo}#${pr}`;
      if (!read.has(repo) || listed.has(key) || wanted.has(key)) continue;
      wanted.add(key);
      let kept = this.viewed.get(key);
      const merged = String(kept?.row?.state ?? '').toUpperCase() === 'MERGED';
      const due = !kept || (!merged && now - kept.at >= (kept.row ? CACHE_MS : FAILED_CACHE_MS));
      if (due && (await this.spare())) {
        let row: Record<string, unknown> | null = null;
        try {
          const raw: unknown = JSON.parse(
            await readPrs(this.run, ['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`]),
          );
          if (raw && typeof raw === 'object' && (raw as { number?: unknown }).number === pr)
            row = raw as Record<string, unknown>;
          if (row) await this.holdsApproval(repo, row);
        } catch (e) {
          // kept as failed, read again after FAILED_CACHE_MS; B-516-T16: what is known outlives a refusal
          if (refusedForLimit(e)) row = kept?.row ?? null;
        }
        kept = { at: now, row };
        this.viewed.set(key, kept);
      }
      if (kept?.row) rows.set(repo, [...(rows.get(repo) ?? []), kept.row]);
    }
    for (const [key, v] of this.viewed) if (!wanted.has(key) && now - v.at >= DAY_MS) this.viewed.delete(key);
    return rows;
  }

  async read(repos: PrRepos, named: readonly { repo: string; pr: number }[] = []): Promise<LandingZoneView> {
    const now = this.now();
    const own = this.own().filter((r) => r.state === 'waiting' || r.state === 'running');
    const seen = own.map((r) => `${r.repo}#${r.pr}:${r.state}:${r.updated}`).join(' ');
    const changed = seen !== this.ownSeen;
    this.ownSeen = seen;
    const fresh =
      !changed && this.kept && now - this.kept.at < (this.kept.view.state === 'ready' ? CACHE_MS : FAILED_CACHE_MS)
        ? this.kept.view
        : await this.readLists(repos, now);
    if (!('lists' in fresh)) return fresh;
    // F-238-T04: a lander's PRs outside its repository's newest 30 are read as the named ones are.
    const held = new Map(fresh.lists.map(([repo]) => [repo, this.held(repo)]));
    const holds = [...held].flatMap(([repo, h]) => (h?.prs ?? []).map((pr) => ({ repo, pr })));
    const extra = await this.namedRows(fresh.lists, [...named, ...holds], now);
    return {
      state: 'ready',
      landers: [...held].flatMap(([repo, h]) => (h ? [{ repo, prs: h.prs }] : [])),
      prs: fresh.lists.flatMap(([repo, list]) =>
        prLandings(repo, [...(list as unknown[]), ...(extra.get(repo) ?? [])], this.classOf, this.recorded),
      ),
      branches: fresh.lists.flatMap(([repo, list]) => openPrBranches(repo, list)),
      trains: fresh.lists.flatMap(([repo, list, runs]) => {
        const rows = new Map(
          (list as Record<string, unknown>[]).flatMap((r) =>
            typeof r?.number === 'number' ? [[r.number, r] as const] : [],
          ),
        );
        const trains = landingTrains(repo, list, now, held.get(repo)).map((t) =>
          t.number === null
            ? t
            : {
                ...t,
                ...trainJobs(rows.get(t.number), runs[t.number] ?? {}),
                failed: t.failed.map((f) => ({
                  ...f,
                  ...(this.tests.get(f.url) ? { test: this.tests.get(f.url)! } : {}),
                })),
              },
        );
        // F-191-T13: NERV's own landings no train or lander carries yet, as one NERV landing of the repository.
        const carried = new Set(trains.filter((t) => !t.landed).flatMap((t) => t.members));
        const mine = own.filter((r) => r.repo === repo && !carried.has(r.pr));
        if (!mine.length) return trains;
        const since = mine.map((r) => r.requested).sort()[0]!;
        const [nerv] = landingTrains(repo, list, now, { prs: mine.map((r) => r.pr), since });
        return [{ ...nerv!, nerv: true }, ...trains];
      }),
    };
  }

  /** F-241-T05: writes `sameSince` into a PR's row when only merges of main came after its approval; unread is not the same. */
  private async holdsApproval(repo: string, row: Record<string, unknown>): Promise<void> {
    delete row.sameSince;
    const approved = approvedBeforeMerges(row);
    const base = typeof row.baseRefName === 'string' && row.baseRefName ? row.baseRefName : 'main';
    if (!approved || !/^[\w][\w./-]*$/.test(base)) return;
    const key = `${repo} ${approved} ${String(row.headRefOid)}`;
    if (!this.same.has(key))
      try {
        const [before, now] = await Promise.all(
          [approved, String(row.headRefOid)].map((sha) =>
            this.run([
              'api',
              `repos/voidbrain/${repo}/compare/${base}...${sha}`,
              '-H',
              'Accept: application/vnd.github.diff',
            ]),
          ),
        );
        this.same.set(key, sameChange(before!, now!));
      } catch (e) {
        // A commit GitHub never compares (gone, or no common history) never will: said once, the approval does not hold
        // and the PR is read again from its base. Any other failure is asked again.
        if (!/HTTP (404|422)|no common ancestor/i.test(String((e as { stderr?: unknown }).stderr ?? e))) return;
        console.warn(`${repo}: GitHub cannot compare ${approved.slice(0, 7)} with ${base}; its approval is not kept.`);
        this.same.set(key, false);
      }
    if (this.same.get(key)) row.sameSince = approved;
  }

  /** F-238-T12: a job's log never changes: it is read once; one that cannot be read is asked again with the lists. */
  private async readTest(repo: string, url: string): Promise<void> {
    const job = /\/job\/(\d+)/.exec(url)?.[1];
    if (!job || this.tests.has(url)) return;
    try {
      const log = await this.run(['run', 'view', '--repo', `voidbrain/${repo}`, '--job', job, '--log-failed']);
      this.tests.set(url, failedTest(log));
    } catch {
      /* the check's name stays alone */
    }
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
    const lists: RepoList[] = [];
    const jobs = new Set<string>();
    for (const repo of repos.allowlist().filter((r) => solution.includes(r))) {
      try {
        const list = await this.rows.read(repo);
        for (const row of Array.isArray(list) ? (list as Record<string, unknown>[]) : [])
          await this.holdsApproval(repo, row);
        // F-191-T13: each open train's workflow runs, for its reruns; a failed read leaves them uncounted
        const runs: RepoList[2] = {};
        for (const t of landingTrains(repo, list, now)) {
          if (t.landed || t.number === null) continue;
          for (const f of t.failed) jobs.add(f.url);
          await Promise.all(t.failed.map((f) => this.readTest(repo, f.url)));
          try {
            const answer: unknown = JSON.parse(
              await this.run([
                'run',
                'list',
                '--repo',
                `voidbrain/${repo}`,
                '--branch',
                `train/${t.members.join('-')}`,
                '--limit',
                '20',
                '--json',
                'workflowName,attempt',
              ]),
            );
            const latest: Record<string, number> = {};
            for (const r of Array.isArray(answer) ? (answer as Record<string, unknown>[]) : []) {
              const name = String(r?.workflowName ?? '');
              if (name && Number.isInteger(r.attempt)) latest[name] = Math.max(latest[name] ?? 0, r.attempt as number);
            }
            runs[t.number] = latest;
          } catch {
            /* reruns not counted for this train */
          }
        }
        lists.push([repo, list, runs]);
      } catch (e) {
        if (e instanceof NoRoom) return this.keep(now, { state: 'failed', reason: e.message });
        const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        return this.keep(now, { state: 'failed', reason: `gh failed for ${repo}: ${first.slice(0, 200)}` });
      }
    }
    for (const url of this.tests.keys()) if (!jobs.has(url)) this.tests.delete(url);
    return this.keep(now, { state: 'ready', lists });
  }

  private keep<V extends NonNullable<LandingZoneReader['kept']>['view']>(at: number, view: V): V {
    this.kept = { at, view };
    return view;
  }
}
