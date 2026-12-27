/**
 * F-204-T01: whether the Coordinator's checkout (config.json `solution.checkout`, where its live index runs from) is
 * behind its origin/main in what matters for the running service: commits touching src/, tools/ or the package files
 * (code), and commits touching .solution.json (the project list it reads from its own checkout). Docs and records never
 * count: the index reads those from its fetched clones at the latest commit.
 */
import { besideJobsGitEnv } from './coding-job.ts';
import { runUpdateGit, type UpdateGitRunner } from './update-availability.ts';

export interface CoordinatorLiveness {
  checkout: string;
  /** The checkout's HEAD: the code the service runs (after its last restart). */
  runningRevision: string | null;
  mainRevision: string | null;
  codeCommits: number;
  projectList: boolean;
  /** False when origin/main is the one last fetched (no fetch, or the fetch failed). */
  fetched: boolean;
  checkedAt: string;
  reason?: string;
}

const SHA = /^[0-9a-f]{40}$/;
const FETCH_BUDGET_MS = 15_000;
/** What the running service is made of; docs and records are read from the clones instead. */
const CODE_PATHS = ['src', 'tools', 'package.json', 'package-lock.json'];

export async function checkCoordinatorLiveness(
  checkout: string,
  options: { fetch?: boolean; git?: UpdateGitRunner; now?: Date } = {},
): Promise<CoordinatorLiveness> {
  const git =
    options.git ??
    ((args: string[], cwd: string) =>
      runUpdateGit(args, cwd, { timeoutMs: FETCH_BUDGET_MS, env: besideJobsGitEnv(cwd, process.env) }));
  const base = {
    checkout,
    runningRevision: null,
    mainRevision: null,
    codeCommits: 0,
    projectList: false,
    fetched: false,
    checkedAt: (options.now ?? new Date()).toISOString(),
  };
  const head = await git(['rev-parse', 'HEAD'], checkout);
  if (head.status !== 0 || !SHA.test(head.out.trim()))
    return { ...base, reason: 'Not a git checkout: config.json solution.checkout.' };
  const runningRevision = head.out.trim();
  let fetched = false,
    fetchError = '';
  if (options.fetch) {
    const f = await git(['fetch', '-q', 'origin', 'main'], checkout);
    fetched = f.status === 0;
    if (!fetched)
      fetchError = f.err
        .replace(/https?:\/\/[^/\s@]+@/gi, 'https://***@')
        .trim()
        .slice(0, 200);
  }
  const main = await git(['rev-parse', 'refs/remotes/origin/main'], checkout);
  if (main.status !== 0 || !SHA.test(main.out.trim()))
    return { ...base, runningRevision, fetched, reason: 'origin/main is unknown in the checkout.' };
  const range = `${runningRevision}..origin/main`;
  const code = await git(['rev-list', '--count', range, '--', ...CODE_PATHS], checkout);
  const list = await git(['rev-list', '--count', range, '--', '.solution.json'], checkout);
  const codeCommits = Number(code.out) || 0,
    projectList = (Number(list.out) || 0) > 0;
  return {
    ...base,
    runningRevision,
    mainRevision: main.out.trim(),
    codeCommits,
    projectList,
    fetched,
    ...(fetchError ? { reason: `Fetch failed: ${fetchError}` } : {}),
  };
}
