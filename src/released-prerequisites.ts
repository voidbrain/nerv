/**
 * F-185-T22: a prerequisite in another repository that publishes releases (a library: one that tags them, as Bricks
 * does) counts as met only once its latest release tag carries the prerequisite's merged code; until then the step
 * that waits on it is not ready and the freeze leaves it out with the reason. A repository with no tag is not a
 * library: its prerequisites count on merge, as before. Read through the GitHub CLI. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { agentCanStart, type WorkGraphNode } from './live-index.ts';
import { awaitsVerification } from './queues.ts';

/** The GitHub CLI with these arguments, its standard output. */
export type GhRun = (args: string[]) => Promise<string>;

const ghLater: GhRun = async (args) =>
  (await promisify(execFile)('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;

const repoOf = (id: string) => id.slice(0, id.indexOf(':'));
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

/** The highest release tag (vMAJOR.MINOR.PATCH), or null when the repository tags none. */
function latestTag(names: string[]): string | null {
  const parsed = names.flatMap((name) => {
    const m = SEMVER.exec(name);
    return m ? [{ name, v: [Number(m[1]), Number(m[2]), Number(m[3])] }] : [];
  });
  parsed.sort((a, b) => b.v[0]! - a.v[0]! || b.v[1]! - a.v[1]! || b.v[2]! - a.v[2]!);
  return parsed[0]?.name ?? null;
}

/**
 * The cross-repository prerequisites of the steps an agent can start that no published release carries, each with
 * the reason in words. A prerequisite's merged PRs that change only docs/ (records) ship nothing and need no release.
 * When GitHub cannot be read, the prerequisite is not counted as released, and the reason says so.
 */
export async function unreleasedPrerequisites(
  nodes: readonly WorkGraphNode[],
  gh: GhRun = ghLater,
): Promise<Map<string, string>> {
  const deps = new Set<string>();
  for (const n of nodes)
    if (n.kind === 'step' && agentCanStart(n) && !awaitsVerification(n))
      for (const d of n.dependsOn) if (repoOf(d) !== n.repo) deps.add(d);
  const out = new Map<string, string>();
  const tags = new Map<string, Promise<string | null>>();
  for (const dep of [...deps].sort()) {
    const repo = repoOf(dep);
    try {
      if (!tags.has(repo))
        tags.set(
          repo,
          gh(['api', `repos/voidbrain/${repo}/tags?per_page=100`]).then((t) =>
            latestTag((JSON.parse(t) as { name: string }[]).map((x) => x.name)),
          ),
        );
      const tag = await tags.get(repo)!;
      if (tag === null) continue;
      const prs = JSON.parse(
        await gh([
          'pr',
          'list',
          '--repo',
          `voidbrain/${repo}`,
          '--state',
          'merged',
          '--search',
          dep.slice(repo.length + 1),
          '--json',
          'number,mergeCommit,files',
          '--limit',
          '50',
        ]),
      ) as { number: number; mergeCommit: { oid: string } | null; files: { path: string }[] }[];
      for (const pr of prs) {
        if (!pr.mergeCommit || pr.files.every((f) => f.path.startsWith('docs/'))) continue;
        const status = (
          await gh(['api', `repos/voidbrain/${repo}/compare/${tag}...${pr.mergeCommit.oid}`, '--jq', '.status'])
        ).trim();
        if (status !== 'behind' && status !== 'identical') {
          out.set(dep, `${dep} is merged (#${pr.number}) but in no published release of ${repo} (latest ${tag})`);
          break;
        }
      }
    } catch (e) {
      const why = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
      out.set(dep, `${dep}: the releases of ${repo} cannot be read: ${why.slice(0, 200)}`);
    }
  }
  return out;
}
