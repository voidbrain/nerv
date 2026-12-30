/**
 * B-649: how the newest runs on a project's main ended. GitHub calls a run failed also when no machine ever took its
 * job: that one did not run. It is started again once for each commit, and says nothing about main. Plain TypeScript.
 */
import type { GhRun } from './released-prerequisites.ts';

const REPO = 'voidbrain';
const FIELDS = 'databaseId,workflowName,conclusion,status,headSha,event,attempt';
/** They end a run and say nothing about the code. */
const NO_ANSWER = ['action_required', 'cancelled', 'skipped'];
const GOOD = ['success', 'neutral', 'skipped'];

interface Run {
  databaseId: number;
  workflowName: string;
  conclusion: string | null;
  status: string;
  headSha: string;
  event: string;
  attempt: number;
}
interface Job {
  conclusion: string | null;
  runner_id?: number | null;
  steps?: unknown[];
}

export interface MainRuns {
  /** Runs on main that have ended with an answer. */
  ended: number;
  /** The newest answer of a workflow is that it failed. */
  failed: Run[];
  /** The newest of a workflow that no machine took; `newest`: nothing of that workflow came after it. */
  notRun: (Run & { newest: boolean })[];
  /** The newest run of a workflow was stopped: what it would have said is not known. */
  stopped: boolean;
}

/** Whether what did not pass in a run is only jobs that no machine ever took. */
async function neverTaken(gh: GhRun, repo: string, run: Run): Promise<boolean> {
  const { total_count: all, jobs } = JSON.parse(
    await gh(['api', `repos/${REPO}/${repo}/actions/runs/${run.databaseId}/jobs?per_page=100`]),
  ) as { total_count: number; jobs: Job[] };
  const bad = jobs.filter((j) => !GOOD.includes(j.conclusion ?? ''));
  return (
    all === jobs.length &&
    bad.length > 0 &&
    bad.every((j) => j.conclusion === 'cancelled' && !j.runner_id && !j.steps?.length)
  );
}

/** The newest ended run of each workflow on main; behind one that did not run, the one before it answers. */
export async function mainRuns(gh: GhRun, repo: string): Promise<MainRuns> {
  const at = ['--repo', `${REPO}/${repo}`, '--branch', 'main', '--event', 'push'];
  const list = JSON.parse(await gh(['run', 'list', ...at, '--limit', '40', '--json', FIELDS])) as Run[];
  // Only a push to our own main says how it is.
  const pushed = list.filter((r) => r.event === 'push');
  const said: MainRuns = { ended: 0, failed: [], notRun: [], stopped: false };
  for (const name of new Set(pushed.map((r) => r.workflowName))) {
    const own = pushed.filter((r) => r.workflowName === name);
    if (own[0]!.conclusion === 'cancelled') said.stopped = true;
    const ended = own.filter((r) => r.status === 'completed' && !NO_ANSWER.includes(r.conclusion ?? ''));
    said.ended += ended.length;
    let first = true;
    for (const run of ended) {
      if (GOOD.includes(run.conclusion ?? '')) break;
      if (!(await neverTaken(gh, repo, run))) {
        said.failed.push(run);
        break;
      }
      if (first) said.notRun.push({ ...run, newest: run === own[0] });
      first = false;
    }
  }
  return said;
}

/** What did not run, in words. */
export const didNotRun = (run: Pick<Run, 'workflowName' | 'headSha'>): string =>
  `${run.workflowName} did not run on main at ${run.headSha.slice(0, 7)}: no machine took it.`;

/** Starts again, once for each commit, what no machine took. Returns what became of each, in words. */
export async function startAgain(gh: GhRun, repo: string, runs: MainRuns['notRun']): Promise<string> {
  const said: string[] = [];
  for (const run of runs) {
    let next = 'NERV starts it again once.';
    // The older one would take the place of a newer one that waits: GitHub keeps one of a workflow in line.
    if (!run.newest) next = 'A newer run waits.';
    else if (run.attempt > 1) next = 'It was started again once already.';
    else
      await gh(['api', '-X', 'POST', `repos/${REPO}/${repo}/actions/runs/${run.databaseId}/rerun-failed-jobs`]).catch(
        (e: unknown) => {
          const why = (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);
          next = `NERV could not start it again: ${why}.`;
        },
      );
    said.push(`${didNotRun(run)} ${next}`);
  }
  return said.join(' ');
}
