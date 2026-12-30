import { gitCommandEnv, jobWorktreeGitEnv, repositoryGitEnv, SUBMODULES_TOO } from './coding-job.ts';
import { redactDiff, redactFile, redactOutput } from './coding-job-output.ts';
import { execFileSync } from 'node:child_process';
import { ghCall } from './gh-call.ts';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * F-090-T11: read-only data for one coding job's view: its PR (number, state, checks, review comments, read through
 * the owner's `gh` login), the diff against the base branch, changed Markdown rendered as sanitised HTML, and the
 * worktree's file tree. Nothing here writes to Git or GitHub.
 */

/** Runs `gh` with these arguments in this repository checkout and returns stdout; throws when gh fails. */
export type GhRunner = (args: string[], cwd: string) => string;

export interface CodingJobLocation {
  jobId: string;
  /** B-390: the repository's own checkout, where gh runs (never the job's worktree). */
  repoPath: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
}

export interface CodingJobView {
  jobId: string;
  branch: string;
  /** F-090-T12: what the job view's Open PR card (coding.push_pr) needs. */
  baseBranch: string;
  worktreePath: string;
  /** F-191-T19: the commit the diff describes; the PR cards approve this one. */
  head: string;
  pr: { number: number; state: string; url: string } | null;
  /** B-516-T08: the PR is merged or closed and the branch's newest commit is not in it: the job ran again. */
  newWork: boolean;
  checks: { name: string; status: string; conclusion: string }[];
  comments: { author: string; state?: string; body: string }[];
  diff: string;
  /** B-565: how many secret values the diff hides; the owner reads it before approving the diff. */
  hidden: number;
  changedFiles: string[];
  docs: { path: string; html: string }[];
  files: string[];
  /** F-216-T02: whether the job's actions are parsed, or why only its raw output is there; absent once NERV forgot it. */
  actions?: { parsed: true } | { parsed: false; reason: string };
}

const JOB_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_DIFF = 512 * 1024;
const MAX_DOC = 256 * 1024;

export const validCodingJobId = (id: string): boolean => JOB_ID.test(id);

/** The worktree a job runs in, as the job runner creates it: `<repo>.worktrees/job-<jobId>`. */
export const codingJobWorktree = (repoPath: string, jobId: string): string =>
  join(dirname(repoPath), `${basename(repoPath)}.worktrees`, `job-${jobId}`);

/** Finds the job's worktree among the allowed repositories; undefined when none has it. Throws on an invalid id. */
export function findCodingJob(
  repos: readonly { localPath: string; defaultBranch: string }[],
  jobId: string,
): CodingJobLocation | undefined {
  if (!validCodingJobId(jobId)) throw new Error('Invalid job id: lowercase letters, digits and dashes only.');
  for (const repo of repos) {
    const worktreePath = codingJobWorktree(repo.localPath, jobId);
    if (existsSync(worktreePath))
      return {
        jobId,
        repoPath: repo.localPath,
        worktreePath,
        branch: `coding/${jobId}`,
        baseBranch: repo.defaultBranch,
      };
  }
  return undefined;
}

/** True when this relative path, symlinks resolved, stays inside the worktree. */
export function insideWorktree(worktreePath: string, rel: string): boolean {
  if (isAbsolute(rel)) return false;
  try {
    const root = realpathSync(worktreePath);
    const target = realpathSync(resolve(root, rel));
    const r = relative(root, target);
    return r !== '' && !r.startsWith('..') && !isAbsolute(r) && !r.startsWith(`..${sep}`);
  } catch {
    return false;
  }
}

export const defaultGh: GhRunner = (args, cwd) =>
  execFileSync('gh', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
    // B-390: gh's own git calls name the checkout's Git folder outright, so a `commondir` a job planted is not followed.
    env: repositoryGitEnv(cwd, gitCommandEnv()),
  });

/** B-436-T02: `defaultGh` as an asynchronous child process (same limit and environment), for a caller on a timer. */
export async function defaultGhAsync(args: string[], cwd: string, timeout = 30_000): Promise<string> {
  const env = repositoryGitEnv(cwd, gitCommandEnv());
  return ghCall(args, { cwd, env, timeout });
}

/** B-390: git about the job never follows the Git folders the job could rewrite (`jobWorktreeGitEnv`). */
const gitOut = (worktreePath: string, args: string[]) =>
  execFileSync('git', args, {
    cwd: worktreePath,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: jobWorktreeGitEnv(worktreePath),
  });

/** B-565: at most `max` characters, cut at the end of a line, so that no half of a secret is left; `note` says so. */
function cut(text: string, max: number, note: string): string {
  return text.length > max ? `${text.slice(0, text.lastIndexOf('\n', max - 1) + 1)}\n[${note} truncated]\n` : text;
}

const lines = (s: string) => s.split('\n').filter(Boolean);

interface GhPr {
  number: number;
  state: string;
  url: string;
  commits?: { oid: string }[];
  statusCheckRollup?: { name?: string; context?: string; status?: string; state?: string; conclusion?: string }[];
  reviews?: { author?: { login?: string }; state?: string; body?: string }[];
  comments?: { author?: { login?: string }; body?: string }[];
}

export function readCodingJobView(loc: CodingJobLocation, gh: GhRunner = defaultGh): CodingJobView {
  const { repoPath, worktreePath, branch, baseBranch } = loc;
  let pr: GhPr | null;
  try {
    pr = JSON.parse(
      gh(['pr', 'view', branch, '--json', 'number,state,url,statusCheckRollup,reviews,comments,commits'], repoPath),
    ) as GhPr;
  } catch {
    pr = null; // no PR yet, or gh unavailable
  }
  // B-390: the branch NERV pushes, not the worktree's HEAD, which the job can point anywhere. F-191-T19: read once as a
  // commit, so the card's diff and the head it approves are the same commit.
  const head = gitOut(worktreePath, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]).trim();
  const range = `${baseBranch}...${head}`;
  // Every hidden value counts, also one past the cut: the page shows each file's own texts (F-216-T04).
  const { text, hidden } = redactDiff(
    gitOut(worktreePath, ['diff', ...SUBMODULES_TOO, '--no-color', '--no-ext-diff', '--no-textconv', range]),
  );
  const changedFiles = lines(gitOut(worktreePath, ['diff', ...SUBMODULES_TOO, '--name-only', range]));
  const docs = changedFiles
    .filter((p) => p.toLowerCase().endsWith('.md') && insideWorktree(worktreePath, p))
    // A submodule can have a document's name.
    .filter((p) => statSync(join(worktreePath, p)).isFile())
    .map((p) => ({
      path: redactOutput(p),
      html: renderMarkdown(cut(redactFile(readFileSync(join(worktreePath, p), 'utf8')).text, MAX_DOC, 'document')),
    }));
  const files = lines(gitOut(worktreePath, ['ls-files', '--cached', '--others', '--exclude-standard']));
  return {
    jobId: loc.jobId,
    branch,
    baseBranch,
    worktreePath,
    head,
    pr: pr ? { number: pr.number, state: pr.state, url: pr.url } : null,
    newWork: !!pr?.commits && pr.state !== 'OPEN' && !pr.commits.some((c) => c.oid === head),
    checks: (pr?.statusCheckRollup ?? []).map((c) => ({
      name: redactOutput(c.name ?? c.context ?? ''),
      status: c.status ?? c.state ?? '',
      conclusion: c.conclusion ?? '',
    })),
    comments: [
      ...(pr?.reviews ?? []).map((r) => ({
        author: r.author?.login ?? '',
        state: r.state ?? '',
        body: redactFile(r.body ?? '').text,
      })),
      ...(pr?.comments ?? []).map((c) => ({ author: c.author?.login ?? '', body: redactFile(c.body ?? '').text })),
    ],
    diff: cut(text, MAX_DIFF, 'diff'),
    hidden,
    changedFiles: changedFiles.map(redactOutput),
    docs,
    files: files.map(redactOutput),
  };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** http(s), mailto, or a target with no scheme at all (relative path or anchor). */
const safeHref = (href: string) => /^(https?|mailto):/i.test(href) || !/^[^/?#]*:/.test(href);

/** Inline markup on already escaped text: code, bold, italic and links with a safe target only. */
function inline(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, href: string) =>
      safeHref(href) ? `<a href="${href}" rel="noopener noreferrer">${text}</a>` : text,
    );
}

/**
 * A small Markdown subset rendered to HTML. Every input character is escaped first, so raw HTML, scripts and event
 * handlers stay text; a link keeps its target only when it is http(s), mailto, an anchor or a relative path.
 * B-237: pipe tables render as tables, a `<br />` as a line break, and a `<details>` section as its summary and text.
 */
export function renderMarkdown(source: string): string {
  const out: string[] = [];
  const src = source.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  let list: string[] = [];
  const text = (s: string) => inline(escapeHtml(s)).replace(/&lt;br\s*\/?&gt;/g, '<br>');
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => text(c.trim()));
  const flush = () => {
    if (para.length) out.push(`<p>${text(para.join(' '))}</p>`);
    if (list.length) out.push(`<ul>${list.map((l) => `<li>${text(l)}</li>`).join('')}</ul>`);
    para = [];
    list = [];
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i];
    if (line.startsWith('```')) {
      flush();
      const code: string[] = [];
      while (++i < src.length && !src[i].startsWith('```')) code.push(src[i]);
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (/^\s*<\/?details>\s*$/.test(line)) {
      flush();
      continue;
    }
    const summary = /^\s*<summary>(.*)<\/summary>\s*$/.exec(line);
    if (summary) {
      flush();
      out.push(`<p><strong>${text(summary[1])}</strong></p>`);
      continue;
    }
    if (line.trim().startsWith('|') && /^\s*\|?\s*:?-{3,}/.test(src[i + 1] ?? '')) {
      flush();
      const head = cells(line);
      const body: string[] = [];
      for (i += 2; i < src.length && src[i].trim().startsWith('|'); i++)
        body.push(
          `<tr>${cells(src[i])
            .map((c) => `<td>${c}</td>`)
            .join('')}</tr>`,
        );
      i--;
      const thead = head.some((c) => c.trim())
        ? `<thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`
        : '';
      out.push(`<table>${thead}<tbody>${body.join('')}</tbody></table>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push(`<h${heading[1].length}>${text(heading[2])}</h${heading[1].length}>`);
    } else if (item) {
      if (para.length) flush();
      list.push(item[1]);
    } else if (!line.trim()) flush();
    else {
      if (list.length) flush();
      para.push(line.trim());
    }
  }
  flush();
  return out.join('\n');
}
