/**
 * B-649: how the newest runs on a project's main ended. GitHub calls a run failed also when no machine ever took its
 * job: that one did not run. It is started again once for each commit, and says nothing about main. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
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
  /** The newest answer of a workflow is good: its name, and that run. */
  good: Map<string, number>;
  /** The newest of a workflow that no machine took; `waits`: a newer one of that workflow has not ended. */
  notRun: (Run & { waits: boolean })[];
  /** The newest run of a workflow was stopped: what it would have said is not known. */
  stopped: boolean;
}

const unclaimed = (j: Job) => j.conclusion === 'cancelled' && !j.runner_id && !j.steps?.length;

/** Whether what did not pass in a run, in any of its attempts, is only jobs that no machine ever took. */
async function neverTaken(gh: GhRun, repo: string, run: Run): Promise<boolean> {
  const earlier = Array.from({ length: Math.max(0, (run.attempt || 1) - 1) }, (_, i) => `/attempts/${i + 1}`);
  // The newest attempt is always read, whatever GitHub says of their number.
  for (const of of ['', ...earlier]) {
    const { total_count: all, jobs } = JSON.parse(
      await gh(['api', `repos/${REPO}/${repo}/actions/runs/${run.databaseId}${of}/jobs?per_page=100`]),
    ) as { total_count: number; jobs: Job[] };
    const bad = jobs.filter((j) => !GOOD.includes(j.conclusion ?? ''));
    // The newest attempt failed: with no job that says why, it is a failure.
    if (!jobs.length || all !== jobs.length || !bad.every(unclaimed) || (!of && !bad.length)) return false;
  }
  return true;
}

/** The newest ended run of each workflow on main; behind one that did not run, the one before it answers. */
export async function mainRuns(gh: GhRun, repo: string): Promise<MainRuns> {
  const at = ['--repo', `${REPO}/${repo}`, '--branch', 'main', '--event', 'push'];
  const list = JSON.parse(await gh(['run', 'list', ...at, '--limit', '40', '--json', FIELDS])) as Run[];
  // Only a push to our own main says how it is.
  const pushed = list.filter((r) => r.event === 'push');
  const said: MainRuns = { ended: 0, failed: [], good: new Map(), notRun: [], stopped: false };
  for (const name of new Set(pushed.map((r) => r.workflowName))) {
    const own = pushed.filter((r) => r.workflowName === name);
    if (own[0]!.conclusion === 'cancelled') said.stopped = true;
    const ended = own.filter((r) => r.status === 'completed' && !NO_ANSWER.includes(r.conclusion ?? ''));
    said.ended += ended.length;
    let first = true;
    for (const run of ended) {
      if (GOOD.includes(run.conclusion ?? '')) {
        if (first) said.good.set(name, run.databaseId);
        break;
      }
      if (!(await neverTaken(gh, repo, run))) {
        said.failed.push(run);
        break;
      }
      if (first)
        said.notRun.push({ ...run, waits: own.slice(0, own.indexOf(run)).some((r) => r.status !== 'completed') });
      first = false;
    }
  }
  return said;
}

/** What did not run, in words. */
export const didNotRun = (run: Pick<Run, 'workflowName' | 'headSha'>): string =>
  `${run.workflowName} did not run on main at ${run.headSha.slice(0, 7)}: no machine took it.`;

/** Starts again, once for each commit, what no machine took. Returns what became of each, in words. */
export async function startAgain(
  db: DatabaseSync,
  gh: GhRun,
  repo: string,
  runs: MainRuns['notRun'],
  now: Date,
): Promise<string> {
  db.exec(
    'CREATE TABLE IF NOT EXISTS main_restarts(project TEXT NOT NULL,workflow TEXT NOT NULL,head TEXT NOT NULL,at TEXT NOT NULL,refused TEXT,PRIMARY KEY(project,workflow,head));',
  );
  const said: string[] = [];
  for (const run of runs) {
    const key = [repo, run.workflowName, run.headSha];
    const asked = db
      .prepare('SELECT refused FROM main_restarts WHERE project=? AND workflow=? AND head=?')
      .get(...key) as { refused: string | null } | undefined;
    let refused = asked?.refused ?? null;
    let next = 'NERV starts it again once.';
    // The older one would take the place of a newer one that waits: GitHub keeps one of a workflow in line.
    if (run.waits) next = 'A newer run waits.';
    else if (run.attempt > 1 || asked) next = 'It was started again once already.';
    else {
      // Kept before it is asked: whatever comes of it, it is not asked twice.
      db.prepare('INSERT INTO main_restarts VALUES(?,?,?,?,NULL)').run(...key, now.toISOString());
      const path = `repos/${REPO}/${repo}/actions/runs/${run.databaseId}/rerun-failed-jobs`;
      await gh(['api', '-X', 'POST', path]).catch((e: unknown) => {
        refused = (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);
        db.prepare('UPDATE main_restarts SET refused=? WHERE project=? AND workflow=? AND head=?').run(refused, ...key);
      });
    }
    if (refused && !run.waits && run.attempt === 1) next = `NERV could not start it again: ${refused}.`;
    said.push(`${didNotRun(run)} ${next}`);
  }
  return said.join(' ');
}
