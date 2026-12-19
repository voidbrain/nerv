/**
 * B-445-T07: the merged work of a repository, read before a freeze so a step a merged PR already names is frozen as a
 * short verify-and-close check (B-445-T02, `shippedSteps`). Main is ruleset-protected, so every main commit lands
 * through a PR: the merged PRs (title, head branch and body, newest first) stand for main's commits. A PR that changes
 * only docs/ ships nothing (records). Read through the GitHub CLI, kept for ten minutes. Plain TypeScript.
 */
import { ghLater, type GhRun } from './released-prerequisites.ts';
import type { ShippedWork } from './queues.ts';

interface MergedPr {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  files: { path: string }[];
}

const STALE_MS = 10 * 60_000;

/** Reads each repository's recently merged PRs; one per service, so its reads are kept across freezes. */
export class ShippedReader {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private readonly kept = new Map<string, { list: ShippedWork[]; at: number }>();

  constructor(gh: GhRun = ghLater, now: () => number = Date.now) {
    this.gh = gh;
    this.now = now;
  }

  /** The merged work of `repos`, and the repositories it could not read, each with the reason. */
  async read(repos: readonly string[]): Promise<{ sources: ShippedWork[]; unread: { repo: string; why: string }[] }> {
    const sources: ShippedWork[] = [];
    const unread: { repo: string; why: string }[] = [];
    for (const repo of repos) {
      const kept = this.kept.get(repo);
      if (kept && this.now() - kept.at < STALE_MS) {
        sources.push(...kept.list);
        continue;
      }
      try {
        const prs = JSON.parse(
          await this.gh([
            'pr',
            'list',
            '--repo',
            `voidbrain/${repo}`,
            '--state',
            'merged',
            '--json',
            'number,title,body,headRefName,files',
            '--limit',
            '50',
          ]),
        ) as MergedPr[];
        const list = prs
          .filter((pr) => pr.files.some((f) => !f.path.startsWith('docs/')))
          .map((pr) => ({ repo, ref: `PR #${pr.number}`, text: `${pr.title}\n${pr.headRefName}\n${pr.body}` }));
        this.kept.set(repo, { list, at: this.now() });
        sources.push(...list);
      } catch (e) {
        const why = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        unread.push({ repo, why: why.slice(0, 120) });
      }
    }
    return { sources, unread };
  }
}
