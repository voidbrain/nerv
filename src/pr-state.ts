/**
 * F-191-T05: a PR's state for the PR buttons (docs/design/F-191-T02.md, build part 1), read from
 * `gh pr view --json` on a repository that is both in the solution and in the owner's coding allowlist, cached 30 s.
 * Plain TypeScript.
 */
import { readFileSync } from 'node:fs';
import { ghList } from './open-prs.ts';
import { reviewClass, reviewGlobs, type ReviewClass } from './review-class.ts';

export const PR_VIEW_FIELDS =
  'state,isDraft,isCrossRepository,mergeable,mergeStateStatus,headRefOid,statusCheckRollup,baseRefName,headRefName,headRepositoryOwner,files';

/** F-241-T01: the globs of this checkout's .harness.json, read once; null when they cannot be read. */
let globs: ReturnType<typeof reviewGlobs> | undefined;
function harnessGlobs(): ReturnType<typeof reviewGlobs> {
  if (globs === undefined) {
    try {
      const file = new URL('../.harness.json', import.meta.url);
      globs = reviewGlobs((JSON.parse(readFileSync(file, 'utf8')) as { verification?: unknown }).verification);
    } catch {
      globs = null;
    }
  }
  return globs;
}
const CACHE_MS = 30_000;

/** The checks together: a failed one beats a pending one; none yet is its own answer. */
export type PrChecks = 'passed' | 'pending' | 'failed' | 'none';
/** The one state a PR's buttons follow, first match wins in this order. */
export type PrStatus = 'merged' | 'closed' | 'fork' | 'draft' | 'conflict' | 'failed' | 'behind' | 'pending' | 'green';

export interface PrState {
  repo: string;
  pr: number;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  fork: boolean;
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  /** GitHub's mergeStateStatus in lowercase (clean, behind, blocked, dirty, draft, unstable, unknown, has_hooks). */
  mergeState: string;
  /** The head commit the buttons are bound to. */
  head: string;
  /** F-191-T06: the branch it merges into, its own branch and the owner of the head repository ('' when gh omits them). */
  base: string;
  headBranch: string;
  headOwner: string;
  checks: PrChecks;
  /** The names of the failed checks. */
  failed: string[];
  status: PrStatus;
  /** F-241-T01: the review the changed files call for (none, quick, design, security). */
  reviewClass: ReviewClass;
}

export type PrStateView = { state: 'ready'; pr: PrState } | { state: 'failed'; reason: string };

const FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** One check of the rollup: a CheckRun has status and conclusion, a StatusContext only state. */
export function outcome(c: Record<string, unknown>): 'passed' | 'pending' | 'failed' {
  const status = String(c.status ?? '').toUpperCase();
  const result = String((status && status !== 'COMPLETED' ? '' : c.conclusion) || c.state || '').toUpperCase();
  if (FAILED.has(result)) return 'failed';
  return PASSED.has(result) ? 'passed' : 'pending';
}

/** The class from gh's changed files; no file list is design (never none), globs that cannot be read are security. */
function classOf(files: unknown): ReviewClass {
  if (!Array.isArray(files)) return 'design';
  const g = harnessGlobs();
  if (!g) return 'security';
  const paths = files
    .map((f) => (f as { path?: unknown } | null)?.path)
    .filter((p): p is string => typeof p === 'string');
  return reviewClass(paths, g);
}

/** `gh pr view --json <PR_VIEW_FIELDS>` to the state the buttons read; throws on anything else. */
export function parsePrState(repo: string, pr: number, value: unknown): PrState {
  const v = value as Record<string, unknown> | null;
  const state = typeof v?.state === 'string' ? v.state.toLowerCase() : '';
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    !['open', 'closed', 'merged'].includes(state) ||
    typeof v.headRefOid !== 'string' ||
    !/^[0-9a-f]{40}$/.test(v.headRefOid)
  )
    throw new Error('gh answered something that is not a pull request');
  const rollup = (Array.isArray(v.statusCheckRollup) ? v.statusCheckRollup : []).filter(
    (c): c is Record<string, unknown> => !!c && typeof c === 'object',
  );
  const outcomes = rollup.map(outcome);
  const failed = rollup.filter((_, i) => outcomes[i] === 'failed').map((c) => String(c.name ?? c.context ?? ''));
  const checks: PrChecks = !rollup.length
    ? 'none'
    : failed.length
      ? 'failed'
      : outcomes.includes('pending')
        ? 'pending'
        : 'passed';
  const mergeable = String(v.mergeable ?? '').toLowerCase();
  const mergeState = String(v.mergeStateStatus ?? 'unknown').toLowerCase();
  const draft = v.isDraft === true;
  const fork = v.isCrossRepository === true;
  const conflict = mergeable === 'conflicting' || mergeState === 'dirty';
  const status: PrStatus =
    state !== 'open'
      ? (state as 'merged' | 'closed')
      : fork
        ? 'fork'
        : draft
          ? 'draft'
          : conflict
            ? 'conflict'
            : checks === 'failed'
              ? 'failed'
              : mergeState === 'behind'
                ? 'behind'
                : checks === 'passed'
                  ? 'green'
                  : 'pending';
  return {
    repo,
    pr,
    state: state as PrState['state'],
    draft,
    fork,
    mergeable: mergeable === 'mergeable' || mergeable === 'conflicting' ? mergeable : 'unknown',
    mergeState,
    head: v.headRefOid,
    base: typeof v.baseRefName === 'string' ? v.baseRefName : '',
    headBranch: typeof v.headRefName === 'string' ? v.headRefName : '',
    headOwner: String((v.headRepositoryOwner as { login?: unknown } | null)?.login ?? ''),
    checks,
    failed,
    status,
    reviewClass: classOf(v.files),
  };
}

/** Where a PR may be read: the coding allowlist (sync, config) and the solution's repositories (the live index). */
export interface PrRepos {
  allowlist: () => readonly string[];
  solution: () => Promise<readonly string[]>;
}

/** Reads PR states through gh, each answer kept 30 s; a refused repository throws, a failed read says why. */
export class PrStateReader {
  private readonly cache = new Map<string, { at: number; view: PrStateView }>();
  private readonly run: (args: string[]) => string;
  private readonly now: () => number;
  constructor(run: (args: string[]) => string = ghList, now: () => number = Date.now) {
    this.run = run;
    this.now = now;
  }

  /** `fresh` (F-191-T06, a card being proposed) skips the cache, so the solution and the head are read now. */
  async read(repo: string, pr: number, repos: PrRepos, opts: { fresh?: boolean } = {}): Promise<PrStateView> {
    if (!repos.allowlist().includes(repo))
      throw new Error(`Repository "${repo}" is not in the owner's coding allowlist (config codingRepos).`);
    const key = `${repo}#${pr}`;
    const now = this.now();
    const kept = this.cache.get(key);
    if (kept && !opts.fresh && now - kept.at < CACHE_MS) return kept.view;
    let solution: readonly string[];
    try {
      solution = await repos.solution();
    } catch (e) {
      const why = e instanceof Error ? e.message : 'no answer';
      return { state: 'failed', reason: `The solution's repositories cannot be read: ${why}`.slice(0, 300) };
    }
    if (!solution.includes(repo)) throw new Error(`Repository "${repo}" is not a repository of the solution.`);
    let out: string;
    try {
      out = this.run(['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`, '--json', PR_VIEW_FIELDS]);
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT')
        return { state: 'failed', reason: 'the GitHub CLI (gh) is not installed' };
      const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
      return { state: 'failed', reason: `gh failed: ${first.slice(0, 200)}` };
    }
    let view: PrStateView;
    try {
      view = { state: 'ready', pr: parsePrState(repo, pr, JSON.parse(out)) };
    } catch {
      return { state: 'failed', reason: 'gh answered something that is not a pull request' };
    }
    for (const [k, c] of this.cache) if (now - c.at >= CACHE_MS) this.cache.delete(k);
    this.cache.set(key, { at: now, view });
    return view;
  }
}
