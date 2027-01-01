/**
 * F-185-T11: a repository's open PR count from the GitHub CLI, the agent's own PRs and the others', so a queue takes no
 * new step while merging lags behind. Plain TypeScript.
 */
import { githubLimit, refusedForLimit } from './github-limit.ts';
import { execFile, execFileSync } from 'node:child_process';
import { gitCommandEnv } from './coding-job.ts';
import type { StillDraft } from './job-rules.ts';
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
  'number,isDraft,changedFiles,files',
  '--limit',
  '1000',
];

function failed(e: unknown): OpenPrCount {
  if ((e as { code?: string }).code === 'ENOENT') return { open: null, why: 'the GitHub CLI (gh) is not installed' };
  const first = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
  return { open: null, why: `gh failed: ${first.slice(0, 200)}` };
}

/** F-185-T48: who has to act on each pull request that cannot become ready by itself (src/still-drafts.ts). */
type Still = ReadonlyMap<number, StillDraft['who']>;

/** The open PRs of voidbrain/`repo`, or why they cannot be counted; those in `still` are named, not counted. */
export function countOpenPrs(
  repo: string,
  run: (args: string[]) => string = ghList,
  still: Still = new Map(),
): OpenPrCount {
  let out: string;
  try {
    out = run(listArgs(repo));
  } catch (e) {
    return failed(e);
  }
  return parsed(out, still);
}

let badJsonLogged = false;

/**
 * B-441-T11: the open and merged PRs opened from `branch` in voidbrain/`repo`, the merged ones first; only the
 * repository's own count, and one GitHub does not name as such is not one. A gh failure
 * rejects, so a caller can tell "no PR" from "no answer" (B-441-T17); an answer that is not a JSON list reads as none
 * and is logged once.
 */
export function branchPrs(
  repo: string,
  branch: string,
  run: (args: string[]) => Promise<string> = ghLater,
): Promise<number[]> {
  const args = [
    'pr',
    'list',
    '--repo',
    `voidbrain/${repo}`,
    '--head',
    branch,
    '--state',
    'all',
    '--json',
    'number,state,isCrossRepository',
  ];
  return run(args).then((out) => {
    try {
      const list: unknown = JSON.parse(out);
      if (Array.isArray(list)) {
        const prs = list as { number?: unknown; state?: unknown; isCrossRepository?: unknown }[];
        const of = (state: string) =>
          prs.flatMap((p) =>
            p?.state === state && p.isCrossRepository === false && typeof p.number === 'number' ? [p.number] : [],
          );
        return [...of('MERGED'), ...of('OPEN')];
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
export function countOpenPrsLater(repo: string, still: Still = new Map()): Promise<OpenPrCount> {
  return new Promise((done) =>
    execFile('gh', listArgs(repo), { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 }, (e, out, stderr) => {
      if (e && refusedForLimit({ stderr })) githubLimit.refuse();
      done(e ? failed(Object.assign(e, { stderr })) : parsed(out, still));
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
    /** B-516-T16: a count of the caller's own is never held, unless it says how. */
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

/**
 * F-185-T54: a PR is a note when every file it changes is a record (docs/work); the words of its step do not count. gh
 * lists 100 files of a PR at most, so a list shorter than `changedFiles` says nothing of the rest.
 */
export const recordsOnly = (p: { changedFiles?: unknown; files?: { path?: unknown }[] }): boolean =>
  Array.isArray(p.files) &&
  p.files.length > 0 &&
  p.files.length === p.changedFiles &&
  p.files.every((f) => typeof f.path === 'string' && f.path.startsWith('docs/work/'));

function parsed(out: string, stuck: Still): OpenPrCount {
  try {
    const list: unknown = JSON.parse(out);
    if (Array.isArray(list)) {
      type Pr = { number?: number; isDraft?: unknown; changedFiles?: unknown; files?: { path?: unknown }[] };
      const all = (list as (Pr | null)[]).filter((p) => p?.isDraft === true);
      const named = (prs: (Pr | null)[]) =>
        prs.flatMap((p) => {
          const who = stuck.get(p?.number ?? 0);
          return who ? [{ pr: p!.number!, who }] : [];
        });
      const still = named(all);
      const ready = named((list as (Pr | null)[]).filter((p) => p?.isDraft !== true)); // F-185-T76
      const notes = all.filter((p) => !stuck.has(p!.number!) && recordsOnly(p!)).length;
      const drafts = all.length - still.length - notes;
      return {
        open: list.length - all.length - ready.length,
        ...(drafts ? { drafts } : {}),
        ...(notes ? { notes } : {}),
        ...(still.length ? { still } : {}),
        ...(ready.length ? { stuck: ready } : {}),
      };
    }
  } catch {
    // An answer that is not JSON falls through to the plain reason.
  }
  return { open: null, why: 'gh answered something that is not a list of PRs' };
}
