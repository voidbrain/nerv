/**
 * B-441-T12: a queue held by its repository's open-PR limit (F-185-T11) is not left to wait on the owner: NERV's lander
 * (src/lander.ts) lands the repository's green, reviewed, non-draft PRs as one train, and the failing ones are named in
 * one message. "Reviewed" is read from GitHub's review decision: a PR sent back (changes requested) is named, never
 * landed; one with no review rule on the repository counts as reviewed (assumption, cheap to undo). Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { queueName } from './queue-runs.ts';
import { PR_VIEW_FIELDS, parsePrState } from './pr-state.ts';

export interface LandGreenResult {
  /** The PRs this call asked the lander to land. */
  started: number[];
  /** A lander already holds the repository: nothing was requested (the lock is checked, never a second lander). */
  running: boolean;
  failing: { pr: number; why: string }[];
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
    const decision = String(raw.reviewDecision ?? '').toUpperCase();
    if (state.status === 'failed') failing.push({ pr: number, why: `check failed: ${state.failed.join(', ')}` });
    else if (state.status === 'conflict') failing.push({ pr: number, why: 'conflicts with its base' });
    else if (state.status === 'green' && decision === 'CHANGES_REQUESTED')
      failing.push({ pr: number, why: 'changes requested' });
    else if (state.status === 'green' && decision !== 'REVIEW_REQUIRED') green.push({ pr: number, head: state.head });
  }
  return { green, failing };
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
  },
): Promise<LandGreenResult> {
  const held = deps.lander.rows().some((r) => r.repo === repo && (r.state === 'waiting' || r.state === 'running'));
  const { green, failing } = partitionPrs(repo, await deps.list(repo));
  if (held) return { started: [], running: true, failing };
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
      `number,reviewDecision,${PR_VIEW_FIELDS}`,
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
    ? `NERV started a lander for ${list(r.started)} (green, reviewed).`
    : r.running
      ? 'a lander already holds the repository; NERV starts no second one.'
      : 'no PR is green and reviewed yet, so no lander started.';
  const fail = r.failing.length ? ` Failing: ${r.failing.map((f) => `#${f.pr} (${f.why})`).join(', ')}.` : '';
  return head + did + fail;
}
