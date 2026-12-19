/**
 * B-441-T12: a queue held by its repository's open-PR limit (F-185-T11) is not left to wait on the owner: NERV's lander
 * (src/lander.ts) lands the repository's green, reviewed, non-draft PRs as one train, and the failing ones are named in
 * one message. Review of #2023: "reviewed" is the owner's rule, a PR comment (no repository has a GitHub review rule,
 * so reviewDecision is empty): the latest "Review verdict:" comment says APPROVE and its "head <sha>" is the PR's
 * current head. One sent back (CHANGES) is named, never landed; one never reviewed, or approved on an older head, waits.
 * Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { queueName } from './queue-runs.ts';
import { PR_VIEW_FIELDS, parsePrState } from './pr-state.ts';

export interface LandGreenResult {
  /** The PRs this call asked the lander to land. */
  started: number[];
  /** A lander already holds the repository: nothing was requested (the lock is checked, never a second lander). */
  running: boolean;
  /** Review of #2023: a merge-when-green outside NERV holds the repository's lock: nothing was requested. */
  outside?: { pid: number; prs: number[] };
  failing: { pr: number; why: string }[];
}

/** The latest "Review verdict:" comment: APPROVE or CHANGES, and the head it names; null when there is none. */
function latestVerdict(comments: unknown): { verdict: 'APPROVE' | 'CHANGES'; head: string | null } | null {
  let found: { verdict: 'APPROVE' | 'CHANGES'; head: string | null } | null = null;
  for (const c of Array.isArray(comments) ? (comments as { body?: unknown }[]) : []) {
    const body = typeof c?.body === 'string' ? c.body : '';
    const v = /Review verdict:\s*(APPROVE|CHANGES)\b/.exec(body);
    if (v)
      found = { verdict: v[1] as 'APPROVE' | 'CHANGES', head: /\bhead\s+([0-9a-f]{40})\b/.exec(body)?.[1] ?? null };
  }
  return found;
}

/** The open PRs the lander may take, and the ones named as failing; drafts, forks and PRs still checking stay quiet. */
export function partitionPrs(
  repo: string,
  list: unknown,
): { green: { pr: number; head: string }[]; failing: { pr: number; why: string }[] } {
  const green: { pr: number; head: string }[] = [];
  const failing: { pr: number; why: string }[] = [];
  for (const raw of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    const number = raw?.number;
    if (typeof number !== 'number') continue;
    let state;
    try {
      state = parsePrState(repo, number, raw);
    } catch {
      continue;
    }
    if (state.state !== 'open') continue;
    const review = latestVerdict(raw.comments);
    if (state.status === 'failed') failing.push({ pr: number, why: `check failed: ${state.failed.join(', ')}` });
    else if (state.status === 'conflict') failing.push({ pr: number, why: 'conflicts with its base' });
    else if (state.status === 'green' && review?.verdict === 'CHANGES')
      failing.push({ pr: number, why: 'changes requested' });
    else if (state.status === 'green' && review?.verdict === 'APPROVE' && review.head === state.head)
      green.push({ pr: number, head: state.head });
  }
  return { green, failing };
}

/**
 * Review of #2023: the merge-when-green lander holding voidbrain/`repo`'s lock (tools/merge-when-green.mjs, F-141-T01:
 * `<cache>/merge-when-green/voidbrain@<repo>.lock`, and the older `voidbrain-<repo>.lock`), read as the tool reads it: a
 * PID that ended or runs no merge-when-green is stale; null when none holds it.
 */
export function outsideLander(
  repo: string,
  cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
): { pid: number; prs: number[] } | null {
  for (const sep of ['-', '@']) {
    let held: { pid?: unknown; prs?: unknown };
    try {
      held = JSON.parse(
        readFileSync(join(cache, 'merge-when-green', `voidbrain${sep}${repo.toLowerCase()}.lock`), 'utf8'),
      );
    } catch {
      continue;
    }
    const pid = held.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid)) continue;
    try {
      process.kill(pid, 0);
      const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
      if (!/merge-when-green/.test(command)) continue;
    } catch {
      continue;
    }
    const prs = Array.isArray(held.prs) ? held.prs.filter((n): n is number => typeof n === 'number') : [];
    return { pid, prs };
  }
  return null;
}

/** What the landing needs of NERV's lander: its rows (the lock) and a request. */
export interface LanderLike {
  rows(): { repo: string; pr: number; state: string }[];
  request(target: { repo: string; pr: number; head: string }, mode: 'train'): unknown;
}

/**
 * Starts the repository's lander for its green PRs, as one train. A repository whose lander still has waiting or running
 * rows gets nothing: the PRs it holds are its own, and a second request would be a second lander.
 */
export async function landGreenPrs(
  repo: string,
  deps: {
    lander: LanderLike;
    list(repo: string): Promise<unknown>;
    /** Review of #2023: a lander outside NERV holding the repository's lock (absent: none is checked). */
    outside?(repo: string): { pid: number; prs: number[] } | null;
  },
): Promise<LandGreenResult> {
  const held = deps.lander.rows().some((r) => r.repo === repo && (r.state === 'waiting' || r.state === 'running'));
  const { green, failing } = partitionPrs(repo, await deps.list(repo));
  if (held) return { started: [], running: true, failing };
  const outside = deps.outside?.(repo);
  if (outside) return { started: [], running: true, outside, failing };
  const started: number[] = [];
  for (const g of green) {
    try {
      deps.lander.request({ repo, pr: g.pr, head: g.head }, 'train');
      started.push(g.pr);
    } catch {
      // already waiting to land, or the repository left the allowlist: the next pass reads it again
    }
  }
  return { started, running: false, failing };
}

/** The open PRs of voidbrain/`repo` with what a lander and the failing list need, off the service's event loop. */
export async function readOpenPrList(repo: string): Promise<unknown> {
  const { stdout } = await promisify(execFile)(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      `voidbrain/${repo}`,
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      `number,comments,${PR_VIEW_FIELDS}`,
    ],
    { encoding: 'utf8', env: gitCommandEnv(), timeout: 30_000 },
  );
  return JSON.parse(stdout) as unknown;
}

const list = (n: number[]) => n.map((x) => `#${x}`).join(', ');

/** The one line for the inbox and the queue log. */
export function landGreenText(queue: number, repo: string, open: number, limit: number, r: LandGreenResult): string {
  const head = `${queueName(queue)} waits on ${repo}'s ${open} open PRs (limit ${limit}): `;
  const did = r.started.length
    ? `NERV started a lander for ${list(r.started)} (green, approved on their head).`
    : r.outside
      ? `another lander (PID ${r.outside.pid}${r.outside.prs.length ? `, landing ${list(r.outside.prs)}` : ''}) holds ${repo}'s landing lock; NERV starts none.`
      : r.running
        ? 'a lander already holds the repository; NERV starts no second one.'
        : 'no PR is green and approved on its head yet, so no lander started.';
  const fail = r.failing.length ? ` Failing: ${r.failing.map((f) => `#${f.pr} (${f.why})`).join(', ')}.` : '';
  return head + did + fail;
}
