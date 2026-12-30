/**
 * B-526 (owner decision 2026-12-22): the scheduled update installs the newest revision of main whose CI is green, PRs
 * merged after the evening's check included. Read from GitHub's public API without a token, so a base without `gh` can
 * update too. Anything that cannot be read is a reason, never green.
 */
const API = 'https://api.github.com/repos/voidbrain/nerv';
const TIMEOUT_MS = 20_000;

export type NewestGreen = { revision: string } | { reason: string };

interface CiRun {
  head_sha?: unknown;
  head_branch?: unknown;
  event?: unknown;
  status?: unknown;
  conclusion?: unknown;
  head_repository?: { full_name?: unknown } | null;
}

/** A completed, successful CI run of a push to main in NERV's own repository. */
const isGreen = (r: CiRun | null): r is CiRun & { head_sha: string } =>
  typeof r?.head_sha === 'string' &&
  /^[0-9a-f]{40}$/.test(r.head_sha) &&
  r.head_branch === 'main' &&
  r.event === 'push' &&
  r.status === 'completed' &&
  r.conclusion === 'success' &&
  r.head_repository?.full_name === 'voidbrain/nerv';

/** The newest green revision of main that is newer than `installed`, or why there is none. */
export async function newestGreenRevision(installed: string, fetchFn: typeof fetch = fetch): Promise<NewestGreen> {
  const read = async (path: string): Promise<unknown> => {
    const response = await fetchFn(API + path, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  try {
    const { workflow_runs: runs } = (await read(
      '/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=20',
    )) as { workflow_runs: (CiRun | null)[] };
    const revision = runs.find(isGreen)?.head_sha;
    if (revision) {
      const { status } = (await read(`/compare/${installed}...${revision}?per_page=1`)) as { status?: unknown };
      if (status === 'ahead') return { revision };
    }
    return { reason: 'CI on main is not green for any revision newer than the installed one.' };
  } catch (error) {
    return { reason: `CI on main could not be read (${error instanceof Error ? error.message : String(error)}).` };
  }
}

/** How many runs one look reads. */
export const RUNS_READ = 100;

interface PushRun {
  head_sha: string;
  event: string;
  head_branch: string;
  status: string;
  conclusion: string | null;
}
const FINE = new Set(['success', 'skipped', 'neutral']);

/** F-256-T18: of the newest runs of a repository, the newest commit of main whose every check ended well; null: none. */
export function newestPassed(runs: readonly PushRun[]): string | null {
  const pushes = runs.filter(
    (r) => r.event === 'push' && r.head_branch === 'main' && /^[0-9a-f]{40}$/.test(r.head_sha),
  );
  // The oldest commit of a full page may have runs on the next one: it is not judged.
  const commits = [...new Set(pushes.map((r) => r.head_sha))];
  if (runs.length >= RUNS_READ) commits.pop();
  return (
    commits.find((sha) =>
      pushes.every((r) => r.head_sha !== sha || (r.status === 'completed' && FINE.has(r.conclusion ?? ''))),
    ) ?? null
  );
}
