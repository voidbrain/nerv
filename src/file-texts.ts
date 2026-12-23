import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactOutput } from './coding-job-output.ts';
import { repositoryGitEnvAsync } from './coding-job.ts';

/** F-216-T04: the most of one file the page gets, in bytes. */
const MAX_TEXT = 256 * 1024;

/** One side of a file: its text with secrets hidden, or why there is none. */
export type FileText =
  { text: string; hidden: boolean } | { missing: 'absent' | 'binary' | 'large' | 'link'; size?: number };

/** A file at a commit. `commit` is a full hash: the caller resolves a branch first. */
export interface FileAt {
  commit: string;
  path: string;
}

/** A changed file between two commits; no line counts for a file that is not text. */
export interface ChangedFile {
  path: string;
  /** The name before, of a renamed file. */
  from?: string;
  state: 'added' | 'modified' | 'deleted' | 'renamed';
  added?: number;
  removed?: number;
}

/** Git on a repository's objects, its config not followed where a job could have written it (B-390). */
export async function repositoryGit(repoPath: string): Promise<(args: string[]) => Promise<Buffer>> {
  // A path is taken as it is written, not as a pattern.
  const env = { ...(await repositoryGitEnvAsync(repoPath)), GIT_LITERAL_PATHSPECS: '1' };
  const run = promisify(execFile);
  return async (args) =>
    (await run('git', args, { cwd: repoPath, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 })).stdout;
}

const STATES: Record<string, ChangedFile['state']> = { A: 'added', D: 'deleted', R: 'renamed' };

/** F-216-T04: the files that differ between two commits, in Git's order. Names are as they are: hide them for a page. */
export async function readChangedFiles(repoPath: string, before: string, after: string): Promise<ChangedFile[]> {
  const git = await repositoryGit(repoPath);
  const options = ['--raw', '--numstat', '-z', '-M', '--no-color', '--no-ext-diff', '--no-textconv'];
  const parts = (await git(['diff', ...options, before, after, '--'])).toString().split('\0');
  const files: ChangedFile[] = [];
  let at = 0;
  // First a line per file with its state, then a line per file with its counts, in the same order.
  while (parts[at]?.startsWith(':')) {
    const state = STATES[/ ([A-Z])\d*$/.exec(parts[at++]!)![1]!] ?? 'modified';
    const from = state === 'renamed' ? { from: parts[at++]! } : {};
    files.push({ path: parts[at++]!, ...from, state });
  }
  for (const file of files) {
    const [added, removed] = parts[at++]!.split('\t');
    if (file.from !== undefined) at += 2;
    if (added !== '-') Object.assign(file, { added: Number(added), removed: Number(removed) });
  }
  return files;
}

/**
 * F-216-T04: a file's two texts from the commits of a repository, never from its working files. Git reads its objects
 * only, so no filter, hook or other program the repository names runs.
 */
export async function readFileTexts(
  repoPath: string,
  before: FileAt,
  after: FileAt,
): Promise<{ before: FileText; after: FileText }> {
  const git = await repositoryGit(repoPath);
  const read = async ({ commit, path }: FileAt): Promise<FileText> => {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new Error('A file is read at a full commit hash.');
    if (path.startsWith('/') || path.endsWith('/') || path.split('/').includes('..'))
      throw new Error('A file is read by its path inside the repository.');
    const [entry] = (await git(['ls-tree', '-z', '-l', '--full-tree', commit, '--', path])).toString().split('\0');
    const found = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/.exec(entry ?? '');
    if (!found || found[2] === 'tree') return { missing: 'absent' };
    // A symlink's text is another path, and a submodule is a commit of another repository.
    if (found[1] === '120000' || found[2] !== 'blob') return { missing: 'link' };
    const size = Number(found[4]);
    if (size > MAX_TEXT) return { missing: 'large', size };
    const data = await git(['cat-file', 'blob', found[3]!]);
    // As git decides it: a zero byte near the start.
    if (data.subarray(0, 8000).includes(0)) return { missing: 'binary', size };
    const text = data.toString('utf8');
    const shown = redactOutput(text);
    return { text: shown, hidden: shown !== text };
  };
  return { before: await read(before), after: await read(after) };
}
