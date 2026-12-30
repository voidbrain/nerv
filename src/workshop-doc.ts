/**
 * F-164 (Workshop v2, the task panel): a step's Markdown (its record) rendered inside NERV with the coding job view's
 * sanitising renderer. Read only from a repository the owner configured in `codingRepos`, only `.md` files under
 * `docs/`, symlinks resolved inside the checkout: NERV never reads an arbitrary path.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { insideWorktree } from './coding-job-view.ts';
import { renderMarkdown } from './markdown.ts';

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const FILE = /^docs\/[A-Za-z0-9._/-]{1,200}\.md$/;
const MAX_BYTES = 256 * 1024;

export type WorkshopDoc = { state: 'ready'; html: string } | { state: 'missing'; reason: string };

export function readWorkshopDoc(
  repos: readonly { id: string; localPath: string }[],
  repo: unknown,
  file: unknown,
): WorkshopDoc {
  const text = workshopDocText(repos, repo, file);
  return typeof text === 'string' ? { state: 'ready', html: renderMarkdown(text) } : text;
}

/** F-169-T06: the same document as plain text (Explain's procedure), or why it cannot be read. */
export function workshopDocText(
  repos: readonly { id: string; localPath: string }[],
  repo: unknown,
  file: unknown,
): string | { state: 'missing'; reason: string } {
  if (typeof repo !== 'string' || !REPO.test(repo)) throw new Error('repo must be a short lowercase name.');
  if (typeof file !== 'string' || !FILE.test(file) || file.split('/').includes('..'))
    throw new Error('file must be a Markdown path under docs/.');
  const checkout = repos.find((r) => r.id === repo);
  if (!checkout) return { state: 'missing', reason: `${repo} is not a configured repository on this Mac` };
  if (!insideWorktree(checkout.localPath, file)) return { state: 'missing', reason: `${file} is not in ${repo}` };
  const path = join(checkout.localPath, file);
  if (statSync(path).size > MAX_BYTES) return { state: 'missing', reason: `${file} is too large to show here` };
  return readFileSync(path, 'utf8');
}
