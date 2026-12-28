/**
 * F-174-T08: the commits of a project for its Git graph: every local branch and worktree and main at the origin, or one
 * of them beside main with each merge as one commit. Read-only, with the comparison's own git (version-compare.ts):
 * nothing is fetched or written, no program of the repository runs, and it ends after the comparison's time.
 */
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';

import { redactOutput } from './coding-job-output.ts';
import { emptyTree, type AllowedCodingRepo } from './coding-job.ts';
import { BRANCH, CompareError, comparing, worktreeAt, worktrees, type CompareOptions } from './version-compare.ts';

/** How many commits can be asked for. */
export const HISTORY_LIMITS = [500, 2000] as const;
const MAX_SUBJECT = 300;
const MAX_AUTHOR = 100;

export interface HistoryRequest {
  /** `all`, or a side of the comparison that has a branch: `checkout` or `worktree:<name>`. */
  show: string;
  limit: number;
}
/** What stands on a commit: a branch (with the worktree it is open in), main at the origin, a worktree without one. */
export interface HistoryRef {
  name: string;
  kind: 'branch' | 'remote' | 'worktree';
  worktree?: string;
}
export interface HistoryCommit {
  hash: string;
  /** Only the first one where each merge is shown as one commit. */
  parents: string[];
  subject: string;
  author: string;
  at: string;
  refs: HistoryRef[];
}
export interface GitHistory {
  repo: string;
  /** Newest first, each before its parents. */
  commits: HistoryCommit[];
  more: boolean;
  /** How many branches and worktrees have no name here, because it holds a secret value or a sign NERV does not take. */
  hidden: number;
  /** The side of the comparison with no file in it, which the first commit is compared with. */
  nothing: string;
}

/** One line of text with secrets hidden, cut at `max`. */
function shown(text: string, max: number): string {
  const safe = redactOutput(text.slice(0, 20 * max)).replace(/[\p{Cc}\p{Cf}]+/gu, ' ');
  return safe.length > max ? `${safe.slice(0, max)}…` : safe;
}

export function gitHistory(
  repo: AllowedCodingRepo,
  { show, limit }: HistoryRequest,
  options: CompareOptions = {},
): Promise<GitHistory> {
  const asked = /^worktree:([^]+)$/.exec(show)?.[1] ?? (show === 'checkout' ? '' : null);
  if (asked === null && show !== 'all')
    return Promise.reject(new CompareError(400, 'show is all, checkout or worktree:<name>.'));
  return comparing(repo, options, async ({ run, algorithm }) => {
    const origin = `refs/remotes/origin/${repo.defaultBranch}`;
    const list = await run.git([
      'for-each-ref',
      '--format=%(objectname) %(objecttype) %(refname)',
      'refs/heads',
      origin,
    ]);
    const tips = list.split('\n').flatMap((line) => {
      const [, hash, name] = /^(\S+) commit refs\/(?:heads|remotes)\/(.+)$/.exec(line) ?? [];
      return hash ? [{ hash, name: name!, remote: line.endsWith(` ${origin}`) }] : [];
    });
    const trees = await worktrees(repo.localPath);
    const checkout = await worktreeAt(
      'checkout',
      await realpath(repo.localPath),
      await realpath(join(repo.localPath, '.git')),
    );
    // A job can write its worktree's HEAD: only a commit this project has counts, by its whole number.
    const heads = [...trees, checkout].flatMap(({ name, head }) =>
      head && 'commit' in head ? [{ name, asked: head.commit }] : [],
    );
    const found = heads.length
      ? await run.git(['cat-file', '--batch-check'], heads.map((h) => `${h.asked}^{commit}\n`).join(''))
      : '';
    const lines = found.split('\n');
    const commitAt = new Map(
      heads.flatMap((h, i) => {
        const hash = /^([0-9a-f]+) commit /.exec(lines[i]!)?.[1];
        return hash ? [[h.asked, hash]] : [];
      }),
    );
    const apart = trees.flatMap(({ name, head }) => {
      const hash = head && 'commit' in head && commitAt.get(head.commit);
      return hash ? [{ hash, name }] : [];
    });
    const here = checkout.head && 'commit' in checkout.head ? commitAt.get(checkout.head.commit) : undefined;
    let from = [...tips, ...apart].map((t) => t.hash).concat(here ?? []);
    if (asked !== null) {
      const head = (asked ? trees.find((w) => w.name === asked) : checkout)?.head;
      const own =
        head &&
        ('commit' in head ? commitAt.get(head.commit) : tips.find((t) => !t.remote && t.name === head.branch)?.hash);
      if (!own) throw new CompareError(404, 'This project has no worktree with that name, or it has no commit.');
      const main = [repo.defaultBranch, `origin/${repo.defaultBranch}`];
      from = [own, ...tips.filter((t) => main.includes(t.name)).map((t) => t.hash)];
    }

    let hidden = 0;
    const refs = new Map<string, HistoryRef[]>();
    const put = (hash: string, ref: HistoryRef) => {
      if (!BRANCH.test(ref.name) || redactOutput(ref.name) !== ref.name) hidden++;
      else refs.set(hash, [...(refs.get(hash) ?? []), ref]);
    };
    const openIn = new Map(trees.flatMap(({ name, head }) => (head && 'branch' in head ? [[head.branch, name]] : [])));
    for (const { hash, name, remote } of tips) {
      const worktree = remote ? undefined : openIn.get(name);
      put(hash, { name, kind: remote ? 'remote' : 'branch', ...(worktree ? { worktree } : {}) });
    }
    for (const { hash, name } of apart) put(hash, { name, kind: 'worktree', worktree: name });

    const fields = ['%H', '%P', '%an', '%aI', '%s'];
    const log = ['log', '-z', '--date-order', `-n${limit + 1}`, `--format=${fields.join('%x00')}`, '--stdin'];
    const out = from.length
      ? await run.git([...log, ...(asked !== null ? ['--first-parent'] : [])], from.join('\n'))
      : '';
    const parts = out.split('\0');
    const commits: HistoryCommit[] = [];
    for (let i = 0; i + fields.length <= parts.length; i += fields.length) {
      const [hash, parents, author, at, subject] = parts.slice(i, i + fields.length) as [string, ...string[]];
      const all = parents!.split(' ').filter(Boolean);
      commits.push({
        hash,
        parents: asked !== null ? all.slice(0, 1) : all,
        subject: shown(subject!, MAX_SUBJECT),
        author: shown(author!, MAX_AUTHOR),
        at: at!,
        refs: refs.get(hash) ?? [],
      });
    }
    return {
      repo: repo.id,
      commits: commits.slice(0, limit),
      more: commits.length > limit,
      hidden,
      nothing: `commit:${emptyTree(algorithm)}`,
    };
  });
}
