/**
 * F-216-T15: resolves untrusted failure paths against a coding job's own commit and decides where each opens:
 * Changes tab (in the job's diff) -> read-only file viewer (F-174-T13) -> GitHub at the pushed commit -> plain text.
 */
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { redactOutput } from './coding-job-output.ts';
import { MAX_FAILURE_PATH_LENGTH, MAX_FAILURE_PATHS, type FailureLinkTarget } from './failure-places.ts';
import { readChangedFiles, repositoryGit, type RunGit } from './file-texts.ts';
import { closedByName } from './file-names.ts';

const FULL_COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const REGULAR_MODES = new Set(['100644', '100755']);

export interface FailureLinkContext {
  repoId: string;
  repoPath: string;
  worktreeJob: string;
  worktreePath: string;
  worktreeExists: boolean;
  branch: string;
  baseBranch: string;
  /** Commit recorded on the run in coding_runs, used if the branch ref is gone. */
  runHead?: string;
  /** Whether coding_runs recorded that this run's commit was pushed. */
  pushed?: boolean;
  prUrl?: string;
  /** True when the caller may use /api/files/read (owner sign-in with terminals on). */
  filesReady: boolean;
  /** Project places exposed by /api/files (e.g. `project:<repoId>/job-<worktreeJob>`). */
  filePlaces?: readonly string[];
}

export interface ResolvedFailurePlaces {
  head?: string;
  places: Record<string, FailureLinkTarget>;
}

/** Validates the body of `POST /api/coding/jobs/:id/places`. */
export function validatePlacesRequest(body: Record<string, unknown>): string[] {
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'paths' || !Array.isArray(body.paths))
    throw new Error('Expected {"paths": string[]}.');
  if (body.paths.length > MAX_FAILURE_PATHS)
    throw new Error(`At most ${MAX_FAILURE_PATHS} paths may be resolved at once.`);
  const out: string[] = [];
  for (const item of body.paths) {
    if (typeof item !== 'string' || item.length > MAX_FAILURE_PATH_LENGTH)
      throw new Error(`Each path must be a string up to ${MAX_FAILURE_PATH_LENGTH} characters.`);
    out.push(item);
  }
  return out;
}

const stripTrailingSlash = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '');

function resolveCommitPath(
  raw: string,
  regularFiles: ReadonlySet<string>,
  regularList: readonly string[],
  worktreePrefixes: readonly string[],
): string | undefined {
  if (!raw || raw.length > MAX_FAILURE_PATH_LENGTH || /[\x00-\x1f\x7f]/.test(raw)) return undefined;
  // Reject URL/URI schemes (http:, https:, file:, javascript:, mailto:, node:, etc.).
  if (/^[A-Za-z][A-Za-z0-9+.-]{1,}:/.test(raw)) return undefined;
  // Reject UNC paths (\\host\share or //host/share).
  if (/^(?:\\\\|\/\/)/.test(raw)) return undefined;

  const norm = raw.replaceAll('\\', '/');
  // Reject Windows drive-relative paths (e.g. C:foo.ts) and embedded colons.
  if (/^[A-Za-z]:(?!\/)/.test(norm)) return undefined;
  const colon = norm.indexOf(':');
  if (colon >= 0 && (colon !== 1 || !/^[A-Za-z]:\//.test(norm))) return undefined;
  if (norm.split('/').includes('..')) return undefined;

  let rel = norm;
  const isWinAbs = /^[A-Za-z]:\//.test(norm);
  const isAbs = norm.startsWith('/') || isWinAbs;
  if (isAbs) {
    let matched: string | undefined;
    for (const prefix of worktreePrefixes) {
      if (!prefix) continue;
      if (isWinAbs) {
        if (norm.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)) {
          matched = norm.slice(prefix.length + 1);
          break;
        }
      } else if (norm.startsWith(`${prefix}/`)) {
        matched = norm.slice(prefix.length + 1);
        break;
      }
    }
    if (matched === undefined) return undefined;
    rel = matched;
  }

  while (rel.startsWith('./')) rel = rel.slice(2);
  if (!rel || rel.startsWith('/') || rel.endsWith('/')) return undefined;
  const parts = rel.split('/');
  if (parts.some((s) => !s || s === '.' || s === '..' || s.toLowerCase() === '.git')) return undefined;

  // Only paths with a folder (or anchored at the worktree root) resolve directly; bare names must match one file.
  if ((isAbs || rel.includes('/')) && regularFiles.has(rel)) return rel;
  const suffix = `/${rel}`;
  const matches = regularList.filter((f) => f === rel || f.endsWith(suffix));
  return matches.length === 1 ? matches[0] : undefined;
}

async function askGit(git: RunGit, args: string[]): Promise<string | undefined> {
  try {
    return (await git(args)).toString('utf8').trim();
  } catch {
    return undefined;
  }
}

async function isAncestor(git: RunGit, commit: string, ref: string): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', commit, ref]);
    return true;
  } catch {
    return false;
  }
}

function githubRepoBase(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim();
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(trimmed) ??
    /^(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(trimmed);
  return match ? `https://github.com/${match[1]}` : undefined;
}

function githubBaseFromPr(prUrl: string | undefined): string | undefined {
  if (!prUrl) return undefined;
  const match = /^https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/pull\/\d+$/.exec(prUrl.trim());
  return match ? `https://github.com/${match[1]}` : undefined;
}

/** Verifies every component from worktreePath to relPath is a real directory/file with no symbolic links. */
async function isPlainWorktreeFile(worktreePath: string, relPath: string): Promise<boolean> {
  try {
    const root = await realpath(worktreePath);
    const parts = relPath.split('/');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      cur = join(cur, parts[i]!);
      const st = await lstat(cur);
      if (st.isSymbolicLink()) return false;
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return false;
    }
    const real = await realpath(cur);
    const rel = relative(root, real);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`);
  } catch {
    return false;
  }
}

/** Resolves candidate untrusted paths against the job's own commit into safe link targets. */
export async function resolveFailureLinks(
  context: FailureLinkContext,
  rawPaths: readonly string[],
): Promise<ResolvedFailurePlaces> {
  const unique = [...new Set(rawPaths)].slice(0, MAX_FAILURE_PATHS);
  if (!unique.length) return { places: {} };

  let git: RunGit;
  try {
    git = await repositoryGit(context.repoPath);
  } catch {
    return { places: {} };
  }

  let head = await askGit(git, ['rev-parse', '--verify', `refs/heads/${context.branch}^{commit}`]);
  if (!head && context.runHead && FULL_COMMIT.test(context.runHead))
    head = await askGit(git, ['rev-parse', '--verify', `${context.runHead}^{commit}`]);
  if (!head || !FULL_COMMIT.test(head)) return { places: {} };

  let treeRaw: string;
  try {
    treeRaw = (await git(['ls-tree', '-r', '-z', head])).toString('utf8');
  } catch {
    return { head, places: {} };
  }

  const regularFiles = new Set<string>();
  const regularList: string[] = [];
  for (const entry of treeRaw.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    if (type !== 'blob' || !REGULAR_MODES.has(mode ?? '') || !path || path.includes('\uFFFD')) continue;
    regularFiles.add(path);
    regularList.push(path);
  }

  const prefixes = new Set<string>([stripTrailingSlash(context.worktreePath)]);
  if (context.worktreeExists) {
    const real = await realpath(context.worktreePath).catch(() => undefined);
    if (real) prefixes.add(stripTrailingSlash(real));
  }
  const worktreePrefixes = [...prefixes];

  // Changes tab requires the worktree and branch to be readable by readCodingJobChanges.
  const changedIndex = new Map<string, number>();
  if (context.worktreeExists) {
    const base = await askGit(git, ['merge-base', `refs/heads/${context.baseBranch}`, head]);
    if (base) {
      const changed = await readChangedFiles(context.repoPath, base, head).catch(() => []);
      for (let i = 0; i < changed.length; i++) {
        const f = changed[i]!;
        if (f.state !== 'deleted') changedIndex.set(f.path, i);
      }
    }
  }

  let pushedChecked: boolean | undefined;
  const isPushed = async (): Promise<boolean> => {
    if (pushedChecked !== undefined) return pushedChecked;
    pushedChecked =
      (await isAncestor(git, head, `refs/remotes/origin/${context.branch}`)) ||
      (await isAncestor(git, head, `refs/remotes/origin/${context.baseBranch}`)) ||
      (context.pushed === true && context.runHead === head);
    return pushedChecked;
  };

  let githubBaseChecked: string | null | undefined;
  const getGithubBase = async (): Promise<string | undefined> => {
    if (githubBaseChecked !== undefined) return githubBaseChecked ?? undefined;
    const remote = await askGit(git, ['remote', 'get-url', 'origin']);
    githubBaseChecked = (remote ? githubRepoBase(remote) : undefined) ?? githubBaseFromPr(context.prUrl) ?? null;
    return githubBaseChecked ?? undefined;
  };

  const filePlace = `project:${context.repoId}/job-${context.worktreeJob}`;
  const viewerAllowed =
    context.worktreeExists && context.filesReady && (!context.filePlaces || context.filePlaces.includes(filePlace));

  const places: Record<string, FailureLinkTarget> = {};
  for (const raw of unique) {
    const repoRel = resolveCommitPath(raw, regularFiles, regularList, worktreePrefixes);
    if (!repoRel) continue;

    // 1. Changes tab when the file is in the job's diff (and the job's folder is still present).
    const idx = changedIndex.get(repoRel);
    if (idx !== undefined) {
      places[raw] = { kind: 'changes', path: redactOutput(repoRel), fileIndex: idx, modified: true };
      continue;
    }

    // Never expose an unredacted secret-bearing path in a file-viewer request or external URL.
    if (redactOutput(repoRel) !== repoRel) continue;

    // 2. Read-only file viewer (F-174-T13) when available and plain on disk.
    if (viewerAllowed && !closedByName(repoRel) && (await isPlainWorktreeFile(context.worktreePath, repoRel))) {
      places[raw] = { kind: 'file', path: repoRel, place: filePlace };
      continue;
    }

    // 3. GitHub at the job's commit, only when that commit was pushed.
    if (await isPushed()) {
      const base = await getGithubBase();
      if (base) {
        const encoded = repoRel.split('/').map(encodeURIComponent).join('/');
        places[raw] = { kind: 'github', path: repoRel, url: `${base}/blob/${head}/${encoded}` };
      }
    }
  }
  return { head, places };
}
