/**
 * B-445-T07: the merged work of a repository, read before a freeze so a step a merged PR already names is frozen as a
 * short verify-and-close check (B-445-T02, `shippedSteps`). Main is ruleset-protected, so every main commit lands
 * through a PR: the merged PRs (title, head branch and body, newest first) stand for main's commits. A PR that changes
 * only docs/ ships nothing (records). Read through the GitHub CLI, all repositories at once under one
 * deadline; a read is kept for ten minutes, a failed one for two. Plain TypeScript.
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
/** B-445 review of #2011: a failed read is kept this long, so the next freeze does not wait on it again. */
const FAILED_MS = 2 * 60_000;
/** One deadline for all repositories, read at once: well under B-441-T09's 10 s answer deadline. */
const DEADLINE_MS = 4_000;

type Read = { ok: true; list: ShippedWork[] } | { ok: false; why: string };

/** Reads each repository's recently merged PRs; one per service, so its reads are kept across freezes. */
export class ShippedReader {
  private readonly gh: GhRun;
  private readonly now: () => number;
  private readonly deadlineMs: number;
  private readonly kept = new Map<string, Read & { at: number }>();
  private readonly pending = new Map<string, Promise<Read>>();

  constructor(gh: GhRun = ghLater, { now = Date.now, deadlineMs = DEADLINE_MS } = {}) {
    this.gh = gh;
    this.now = now;
    this.deadlineMs = deadlineMs;
  }

  /**
   * The merged work of `repos`, and the repositories it could not read, each with the reason. All are read at once;
   * one that has not answered by the deadline is unread this time, and its answer, when it comes, is kept.
   */
  async read(repos: readonly string[]): Promise<{ sources: ShippedWork[]; unread: { repo: string; why: string }[] }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Read>((done) => {
      timer = setTimeout(
        () => done({ ok: false, why: `GitHub did not answer within ${this.deadlineMs / 1000} s` }),
        this.deadlineMs,
      );
    });
    try {
      const reads = await Promise.all(repos.map((repo) => Promise.race([this.readOne(repo), late])));
      const sources: ShippedWork[] = [];
      const unread: { repo: string; why: string }[] = [];
      reads.forEach((r, i) => (r.ok ? sources.push(...r.list) : unread.push({ repo: repos[i]!, why: r.why })));
      return { sources, unread };
    } finally {
      clearTimeout(timer);
    }
  }

  private readOne(repo: string): Promise<Read> {
    const kept = this.kept.get(repo);
    if (kept && this.now() - kept.at < (kept.ok ? STALE_MS : FAILED_MS)) return Promise.resolve(kept);
    const running = this.pending.get(repo);
    if (running) return running;
    const read = (async (): Promise<Read> => {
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
        return { ok: true, list };
      } catch (e) {
        const why = String((e as { stderr?: string }).stderr || (e as Error).message).split('\n')[0]!;
        return { ok: false, why: why.slice(0, 120) };
      }
    })().then((r) => {
      this.kept.set(repo, { ...r, at: this.now() });
      this.pending.delete(repo);
      return r;
    });
    this.pending.set(repo, read);
    return read;
  }
}
