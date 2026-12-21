/**
 * F-191-T06: Update from main and Rerun failed check, two approval-card actions bound to a PR's head
 * (docs/design/F-191-T02.md, build part 2, with the 2026-12-11 design review's changes). The runtime checks the
 * solution and the live head when a card is proposed; these executors re-check what the nervous process sees itself:
 * the coding allowlist, the bound head and the PR's state through gh. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import { gitCommandEnv } from './coding-job.ts';
import { parsePrState, PR_VIEW_FIELDS, type PrState } from './pr-state.ts';

export const GITHUB_WRITE_TOOLS: readonly string[] = [
  'github.update_branch',
  'github.rerun_failed',
  'github.land_pr',
  'github.train_add',
];

export interface PrTarget {
  repo: string;
  pr: number;
  head: string;
}

/** gh with argv only, and without GH_REPO or GH_HOST, so every call goes to the explicit voidbrain path. */
function gh(args: string[]): string {
  const env = gitCommandEnv();
  delete env.GH_REPO;
  delete env.GH_HOST;
  return execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env, timeout: 20_000 });
}

/** The card's arguments: exactly repo, pr and head; the repository must be in the coding allowlist. */
export function parsePrTarget(args: Record<string, unknown>, allowlist: readonly string[]): PrTarget {
  if (Object.keys(args).some((k) => k !== 'repo' && k !== 'pr' && k !== 'head'))
    throw new Error('Arguments allowed: repo, pr, head.');
  const { repo, pr, head } = args;
  if (typeof repo !== 'string' || !allowlist.includes(repo))
    throw new Error(`Repository "${String(repo)}" is not in the owner's coding allowlist (config codingRepos).`);
  if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr <= 0)
    throw new Error('pr must be a whole number above 0.');
  if (typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head))
    throw new Error('head must be the 40-character commit SHA of the PR head.');
  return { repo, pr, head };
}

/** Why the PR may not be written to now, or null: open, not draft, not a fork, on the default branch, same head. */
export function writeRefusal(state: PrState, head: string, defaultBranch: string): string | null {
  const at = `${state.repo}#${state.pr}`;
  if (state.state !== 'open') return `${at} is ${state.state}.`;
  if (state.draft) return `${at} is a draft.`;
  if (state.fork || state.headOwner !== 'voidbrain') return `${at} comes from a fork.`;
  if (state.base !== defaultBranch) return `${at} targets ${state.base || 'no branch'}, not ${defaultBranch}.`;
  if (state.head !== head)
    return `${at} has a new head (${state.head.slice(0, 8)}) since the card (${head.slice(0, 8)}); nothing was changed.`;
  return null;
}

export function readForWrite(target: PrTarget, defaultBranch: string): PrState {
  const out = gh(['pr', 'view', String(target.pr), '--repo', `voidbrain/${target.repo}`, '--json', PR_VIEW_FIELDS]);
  const state = parsePrState(target.repo, target.pr, JSON.parse(out));
  const why = writeRefusal(state, target.head, defaultBranch);
  if (why) throw new Error(why);
  return state;
}

/** GitHub merges the base into the PR branch only while its head is still the card's head (422 otherwise). */
export function updateBranch(target: PrTarget, defaultBranch: string): { repo: string; pr: number; head: string } {
  readForWrite(target, defaultBranch);
  try {
    gh([
      'api',
      '-X',
      'PUT',
      `repos/voidbrain/${target.repo}/pulls/${target.pr}/update-branch`,
      '-f',
      `expected_head_sha=${target.head}`,
    ]);
  } catch (e) {
    const said = String((e as { stderr?: string }).stderr || (e as Error).message);
    if (/expected head sha/i.test(said))
      throw new Error(`${target.repo}#${target.pr} has a new head since the card; nothing was changed.`);
    throw new Error(`gh failed: ${said.split('\n')[0]!.slice(0, 200)}`);
  }
  return { repo: target.repo, pr: target.pr, head: target.head };
}

/** The failed runs of this PR at this head: its pull_request runs, or push runs on its branch, in its repository (a
 * cancelled run is left: a newer run superseded it). */
export function failedRunsFor(
  runs: readonly unknown[],
  target: PrTarget,
  headBranch: string,
  firstAttemptOnly = false,
): number[] {
  return runs
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .filter(
      (r) =>
        // B-441-T13: a run past its first attempt was re-run once already: never again
        (!firstAttemptOnly || (r.run_attempt ?? 1) === 1) &&
        r.head_sha === target.head &&
        (r.event === 'pull_request' || (r.event === 'push' && r.head_branch === headBranch)) &&
        (r.head_repository as { full_name?: unknown } | null)?.full_name === `voidbrain/${target.repo}` &&
        Array.isArray(r.pull_requests) &&
        r.pull_requests.some((p) => (p as { number?: unknown } | null)?.number === target.pr) &&
        r.status === 'completed' &&
        ['failure', 'timed_out', 'startup_failure'].includes(String(r.conclusion)),
    )
    .map((r) => r.id)
    .filter((id): id is number => Number.isSafeInteger(id) && (id as number) > 0);
}

/** Reruns only the failed jobs of the failed runs of this PR at the card's head; refused when there are none. */
export function rerunFailed(
  target: PrTarget,
  defaultBranch: string,
  firstAttemptOnly = false,
): { repo: string; pr: number; reran: number[] } {
  const state = readForWrite(target, defaultBranch);
  const listed = JSON.parse(
    gh(['api', `repos/voidbrain/${target.repo}/actions/runs?head_sha=${target.head}&per_page=100`]),
  ) as { workflow_runs?: unknown };
  const ids = failedRunsFor(
    Array.isArray(listed.workflow_runs) ? listed.workflow_runs : [],
    target,
    state.headBranch,
    firstAttemptOnly,
  );
  if (!ids.length) throw new Error(`No failed run of ${target.repo}#${target.pr} at this head to rerun.`);
  for (const id of ids)
    gh(['api', '-X', 'POST', `repos/voidbrain/${target.repo}/actions/runs/${id}/rerun-failed-jobs`]);
  return { repo: target.repo, pr: target.pr, reran: ids };
}
