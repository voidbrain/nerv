/**
 * F-191-T06: Update from main and Rerun failed check, two approval-card actions bound to a PR's head
 * (docs/design/F-191-T02.md, build part 2, with the 2026-12-11 design review's changes). The runtime checks the
 * solution and the live head when a card is proposed; these executors re-check what the nervous process sees itself:
 * the coding allowlist, the bound head and the PR's state through gh. Plain TypeScript.
 */
import { gitCommandEnv } from './coding-job.ts';
import { OutcomeUnknown, type ActionLine } from './late-action.ts';
import { ghCall } from './gh-call.ts';
import { inGithubTurn, saidBy, type GithubTurn } from './github-turn.ts';
import type { LandingMode, LandingRow } from './lander.ts';
import { parsePrState, PR_VIEW_FIELDS, type PrState } from './pr-state.ts';
import { countGh } from './github-spend.ts';

export const GITHUB_WRITE_TOOLS: readonly string[] = [
  'github.update_branch',
  'github.rerun_failed',
  'github.land_pr',
  'github.train_add',
];

/** B-632: every action whose card is bound to a PR's head; the runtime checks that head when it is proposed. */
export const HEAD_BOUND_TOOLS: readonly string[] = [...GITHUB_WRITE_TOOLS, 'coding.approve_pr'];

export interface PrTarget {
  repo: string;
  pr: number;
  head: string;
}

/** gh with argv only, and without GH_REPO or GH_HOST, so every call goes to the explicit voidbrain path. */
export async function gh(args: string[], timeout: number): Promise<string> {
  const env = gitCommandEnv();
  delete env.GH_REPO;
  delete env.GH_HOST;
  countGh('Actions', args);
  return ghCall(args, { env, timeout });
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

/** The PR a head-bound card names; the approval of a job's PR names its job too. */
export function cardTarget(tool: string, args: Record<string, unknown>, allowlist: readonly string[]): PrTarget {
  if (tool !== 'coding.approve_pr') return parsePrTarget(args, allowlist);
  const { jobId, ...target } = args;
  const parsed = parsePrTarget(target, allowlist);
  if (typeof jobId !== 'string' || !jobId) throw new Error('jobId must name the coding job.');
  return parsed;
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

export async function readForWrite(
  turn: GithubTurn,
  target: PrTarget,
  defaultBranch: string,
  run: (args: string[], timeoutMs: number) => Promise<string> = gh,
): Promise<PrState> {
  const view = ['pr', 'view', String(target.pr), '--repo', `voidbrain/${target.repo}`, '--json', PR_VIEW_FIELDS];
  const out = await turn.gh((ms) => run(view, ms));
  const state = parsePrState(target.repo, target.pr, JSON.parse(out));
  const why = writeRefusal(state, target.head, defaultBranch);
  if (why) throw new Error(why);
  return state;
}

/** One approved action on this PR, in its turn. */
const onPr = <T>(target: PrTarget, line: ActionLine | undefined, act: (turn: GithubTurn) => Promise<T>) =>
  inGithubTurn(`${target.repo}#${target.pr}`, line, act);

/** GitHub merges the base into the PR branch only while its head is still the card's head (422 otherwise). */
export function updateBranch(
  target: PrTarget,
  defaultBranch: string,
  line?: ActionLine,
): Promise<{ repo: string; pr: number; head: string }> {
  return onPr(target, line, async (turn) => {
    await readForWrite(turn, target, defaultBranch);
    turn.start();
    const update = `repos/voidbrain/${target.repo}/pulls/${target.pr}/update-branch`;
    try {
      await turn.gh((ms) => gh(['api', '-X', 'PUT', update, '-f', `expected_head_sha=${target.head}`], ms));
    } catch (e) {
      const { stderr } = e as { stderr?: string };
      if (stderr === undefined) throw e;
      if (/expected head sha/i.test(stderr))
        throw new Error(`${target.repo}#${target.pr} has a new head since the card; nothing was changed.`);
      throw new Error(`gh failed: ${saidBy(e)}`);
    }
    return { repo: target.repo, pr: target.pr, head: target.head };
  });
}

/** The lander takes the PR only when it is open, not a draft or a fork, on the default branch and at the card's head. */
export function askToLand(
  lander: { request(target: PrTarget, mode: LandingMode): LandingRow },
  target: PrTarget,
  defaultBranch: string,
  mode: LandingMode,
  line?: ActionLine,
): Promise<Pick<LandingRow, 'repo' | 'pr' | 'head' | 'state'>> {
  return onPr(target, line, async (turn) => {
    await readForWrite(turn, target, defaultBranch);
    turn.start();
    const { repo, pr, head, state } = lander.request(target, mode);
    return { repo, pr, head, state };
  });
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
  line?: ActionLine,
): Promise<{ repo: string; pr: number; reran: number[] }> {
  return onPr(target, line, async (turn) => {
    const state = await readForWrite(turn, target, defaultBranch);
    const runs = `repos/voidbrain/${target.repo}/actions/runs`;
    const listed = JSON.parse(
      await turn.gh((ms) => gh(['api', `${runs}?head_sha=${target.head}&per_page=100`], ms)),
    ) as {
      workflow_runs?: unknown;
    };
    const ids = failedRunsFor(
      Array.isArray(listed.workflow_runs) ? listed.workflow_runs : [],
      target,
      state.headBranch,
    );
    if (!ids.length) throw new Error(`No failed run of ${target.repo}#${target.pr} at this head to rerun.`);
    turn.start();
    for (const [done, id] of ids.entries())
      try {
        if (done) turn.goOn();
        await turn.gh((ms) => gh(['api', '-X', 'POST', `${runs}/${id}/rerun-failed-jobs`], ms));
      } catch (e) {
        if (!done) throw e;
        const Same = e instanceof OutcomeUnknown ? OutcomeUnknown : Error;
        throw new Same(`${done} of ${ids.length} failed runs were started again, then: ${saidBy(e)}`);
      }
    return { repo: target.repo, pr: target.pr, reran: ids };
  });
}
