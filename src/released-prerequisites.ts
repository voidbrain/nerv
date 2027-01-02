/**
 * F-185-T22: a prerequisite in another repository that publishes releases (a library: one that tags them, as Bricks
 * does) counts as met only once its latest release tag carries the prerequisite's merged code; until then the step
 * that waits on it is not ready and the freeze leaves it out with the reason. A repository with no tag, or one GitHub
 * does not know (a configured repository that is not on GitHub), is not a library: its prerequisites count on merge,
 * as before. Read through the GitHub CLI, kept across freezes and capped per freeze. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { GithubSpend } from './github-spend.ts';
import { agentCanStart, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification } from './queues.ts';

/** The GitHub CLI with these arguments, its standard output. */
export type GhRun = (args: string[]) => Promise<string>;

/** F-280-T01: gh whose questions are counted under `who`, the part of NERV that asks. */
export function ghLaterAs(who: string, timeout = 10_000): GhRun {
  return (args) =>
    new GithubSpend().counted(
      async (a) => (await promisify(execFile)('gh', a, { encoding: 'utf8', env: gitCommandEnv(), timeout })).stdout,
      who,
    )(args);
}

const repoOf = (id: string) => id.slice(0, id.indexOf(':'));
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;
/** Tags and PR lists are read again after this long; a compare of a tag and a commit never changes. */
const STALE_MS = 10 * 60_000;
/** One freeze reads GitHub at most this many times, and for at most this long; the rest waits for the next freeze. */
const MAX_CALLS = 20;
const DEADLINE_MS = 30_000;

/** The highest release tag (vMAJOR.MINOR.PATCH), or null when the repository tags none. */
function latestTag(names: string[]): string | null {
  const parsed = names.flatMap((name) => {
    const m = SEMVER.exec(name);
    return m ? [{ name, v: [Number(m[1]), Number(m[2]), Number(m[3])] }] : [];
  });
  parsed.sort((a, b) => b.v[0]! - a.v[0]! || b.v[1]! - a.v[1]! || b.v[2]! - a.v[2]!);
  return parsed[0]?.name ?? null;
}

interface MergedPr {
  number: number;
  title: string;
  headRefName: string;
  mergeCommit: { oid: string } | null;
  files: { path: string }[];
}

/** The PR names the step exactly: its ID as a whole word in the title, or in the head branch (any case). */
function namesStep(pr: MergedPr, id: string): boolean {
  const word = new RegExp(`(^|[^A-Za-z0-9])${id}(?![0-9])`, 'i');
  return word.test(pr.title) || word.test(pr.headRefName);
}

class Budget extends Error {}

/** Reads which cross-repository prerequisites no published release carries; one per service, so its reads are kept. */
export class ReleaseReader {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private readonly maxCalls: number;
  private readonly tags = new Map<string, { tag: string | null; at: number }>();
  private readonly prs = new Map<string, { list: MergedPr[]; at: number }>();
  private readonly compares = new Map<string, string>();

  constructor(gh: GhRun = ghLaterAs('release reader'), { now = Date.now, maxCalls = MAX_CALLS } = {}) {
    this.gh = gh;
    this.now = now;
    this.maxCalls = maxCalls;
  }

  /**
   * The cross-repository prerequisites of the steps an agent can start that no published release carries, each with
   * the reason in words. Only merged PRs that name the step and change files outside docs/ (records ship nothing) count.
   * When GitHub cannot be read, or this freeze's reads ran out, the prerequisite is not counted as released.
   */
  async unreleased(nodes: readonly WorkGraphNode[]): Promise<Map<string, string>> {
    const deps = new Set<string>();
    for (const n of nodes)
      if (n.kind === 'step' && agentCanStart(n) && !awaitsVerification(n))
        for (const d of n.dependsOn) if (repoOf(d) !== n.repo) deps.add(d);
    const out = new Map<string, string>();
    const start = this.now();
    let calls = 0;
    const read = async (args: string[]) => {
      if (calls >= this.maxCalls) throw new Budget(`${this.maxCalls} GitHub reads`);
      if (this.now() - start >= DEADLINE_MS) throw new Budget('GitHub reads took too long');
      calls++;
      return this.gh(args);
    };
    for (const dep of [...deps].sort()) {
      const repo = repoOf(dep);
      const id = dep.slice(repo.length + 1);
      try {
        const tag = await this.latest(repo, read);
        if (tag === null) continue;
        for (const pr of await this.merged(repo, id, read)) {
          if (!pr.mergeCommit || pr.files.every((f) => f.path.startsWith('docs/'))) continue;
          const key = `${repo} ${tag}...${pr.mergeCommit.oid}`;
          if (!this.compares.has(key))
            this.compares.set(
              key,
              (
                await read(['api', `repos/voidbrain/${repo}/compare/${tag}...${pr.mergeCommit.oid}`, '--jq', '.status'])
              ).trim(),
            );
          const status = this.compares.get(key);
          if (status !== 'behind' && status !== 'identical') {
            out.set(dep, `${dep} is merged (#${pr.number}) but in no published release of ${repo} (latest ${tag})`);
            break;
          }
        }
      } catch (e) {
        if (e instanceof Budget) out.set(dep, `${dep}: not checked in this freeze: ${e.message}`);
        else {
          const why = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
          out.set(dep, `${dep}: the releases of ${repo} cannot be read: ${why.slice(0, 200)}`);
        }
      }
    }
    return out;
  }

  /** The repository's latest release tag; null when it tags none or GitHub does not know it (HTTP 404). */
  private async latest(repo: string, read: GhRun): Promise<string | null> {
    const kept = this.tags.get(repo);
    if (kept && this.now() - kept.at < STALE_MS) return kept.tag;
    let tag: string | null;
    try {
      tag = latestTag(
        (JSON.parse(await read(['api', `repos/voidbrain/${repo}/tags?per_page=100`])) as { name: string }[]).map(
          (x) => x.name,
        ),
      );
    } catch (e) {
      if (!/HTTP 404|Not Found/.test(String((e as { stderr?: string }).stderr ?? ''))) throw e;
      tag = null;
    }
    this.tags.set(repo, { tag, at: this.now() });
    return tag;
  }

  /** The merged PRs that name the step exactly (the search also finds loose matches, which are dropped). */
  private async merged(repo: string, id: string, read: GhRun): Promise<MergedPr[]> {
    const key = `${repo}:${id}`;
    const kept = this.prs.get(key);
    if (kept && this.now() - kept.at < STALE_MS) return kept.list;
    const found = JSON.parse(
      await read([
        'pr',
        'list',
        '--repo',
        `voidbrain/${repo}`,
        '--state',
        'merged',
        '--search',
        id,
        '--json',
        'number,title,headRefName,mergeCommit,files',
        '--limit',
        '50',
      ]),
    ) as MergedPr[];
    const list = found.filter((pr) => namesStep(pr, id));
    this.prs.set(key, { list, at: this.now() });
    return list;
  }
}
