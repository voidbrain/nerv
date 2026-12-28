/**
 * F-185-T11: a repository's open PR count from the GitHub CLI, the agent's own PRs and the others', so a queue takes no
 * new step while merging lags behind. Plain TypeScript.
 */
import { githubLimit, refusedForLimit } from './github-limit.ts';
import { execFile, execFileSync } from 'node:child_process';
import { gitCommandEnv } from './coding-job.ts';
import type { OpenPrCount } from './queues.ts';

export const ghList = (args: string[], timeout = 20_000): string =>
  execFileSync('gh', args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: gitCommandEnv(),
    timeout,
  });

const listArgs = (repo: string) => [
  'pr',
  'list',
  '--repo',
  `voidbrain/${repo}`,
  '--state',
  'open',
  '--json',
  'number,isDraft',
  '--limit',
  '1000',
];

function failed(e: unknown): OpenPrCount {
  if ((e as { code?: string }).code === 'ENOENT') return { open: null, why: 'the GitHub CLI (gh) is not installed' };
  const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
  return { open: null, why: `gh failed: ${first.slice(0, 200)}` };
}

/** The open PRs of voidbrain/`repo`, or why they cannot be counted. */
export function countOpenPrs(repo: string, run: (args: string[]) => string = ghList): OpenPrCount {
  let out: string;
  try {
    out = run(listArgs(repo));
  } catch (e) {
    return failed(e);
  }
  return parsed(out);
}

let badJsonLogged = false;

/**
 * B-441-T11: the PR numbers opened from `branch` in voidbrain/`repo`, in any state. A gh failure rejects, so a caller
 * can tell "no PR" from "no answer" (B-441-T17); an answer that is not a JSON list reads as none and is logged once.
 */
export function branchPrs(
  repo: string,
  branch: string,
  run: (args: string[]) => Promise<string> = ghLater,
): Promise<number[]> {
  const args = ['pr', 'list', '--repo', `voidbrain/${repo}`, '--head', branch, '--state', 'all', '--json', 'number'];
  return run(args).then((out) => {
    try {
      const list: unknown = JSON.parse(out);
      if (Array.isArray(list)) {
        return (list as { number?: unknown }[]).flatMap((p) => (typeof p?.number === 'number' ? [p.number] : []));
      }
    } catch {
      // Falls through to the single log line.
    }
    if (!badJsonLogged) {
      badJsonLogged = true;
      console.error('gh answered something that is not a list of PRs for a branch check.');
    }
    return [];
  });
}

const ghLater = (args: string[]): Promise<string> =>
  new Promise((done, fail) =>
    execFile('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 }, (e, out) =>
      e ? fail(e) : done(out),
    ),
  );

/** F-185-T12: the same count without blocking the service while gh runs. */
export function countOpenPrsLater(repo: string): Promise<OpenPrCount> {
  return new Promise((done) =>
    execFile('gh', listArgs(repo), { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 }, (e, out, stderr) => {
      if (e && refusedForLimit({ stderr })) githubLimit.refuse();
      done(e ? failed(Object.assign(e, { stderr })) : parsed(out));
    }),
  );
}

/**
 * F-185-T12: each repository's last open PR count for the river and the Timeline, which read it every 30 s: a read
 * answers at once from the last count (none before the first) and starts one refresh in the background when the
 * count is older than `maxAgeMs`.
 */
export class OpenPrCounts {
  private readonly known = new Map<string, { count: OpenPrCount; at: number }>();
  private readonly pending = new Set<string>();
  private readonly count: (repo: string) => Promise<OpenPrCount>;
  private readonly maxAgeMs: number;
  private readonly now: () => number;
  private readonly spare: () => Promise<boolean>;
  constructor(
    count: (repo: string) => Promise<OpenPrCount> = countOpenPrsLater,
    maxAgeMs = 60_000,
    now: () => number = Date.now,
    /** B-516-T16: a count of the caller's own is never held. */
    spare: () => Promise<boolean> = async () => count !== countOpenPrsLater || githubLimit.spare(),
  ) {
    this.spare = spare;
    this.count = count;
    this.maxAgeMs = maxAgeMs;
    this.now = now;
  }

  get(repo: string): OpenPrCount | undefined {
    const k = this.known.get(repo);
    if ((!k || this.now() - k.at > this.maxAgeMs) && !this.pending.has(repo)) {
      this.pending.add(repo);
      void this.spare()
        .then((room) => (room || !k ? this.count(repo) : k.count)) // B-516-T16: the last count while the limit is short
        .catch((e: unknown) => ({ open: null, why: e instanceof Error ? e.message : 'the count failed' }))
        .then((read) => {
          // B-516-T16: a refusal for the limit keeps the last count too
          const count = k && read.open === null && refusedForLimit({ message: read.why }) ? k.count : read;
          this.known.set(repo, { count, at: this.now() });
          this.pending.delete(repo);
        });
    }
    return k?.count;
  }
}

function parsed(out: string): OpenPrCount {
  try {
    const list: unknown = JSON.parse(out);
    if (Array.isArray(list)) {
      const drafts = list.filter((p) => (p as { isDraft?: unknown } | null)?.isDraft === true).length;
      return drafts ? { open: list.length - drafts, drafts } : { open: list.length };
    }
  } catch {
    // An answer that is not JSON falls through to the plain reason.
  }
  return { open: null, why: 'gh answered something that is not a list of PRs' };
}
