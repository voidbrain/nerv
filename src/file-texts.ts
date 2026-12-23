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

/**
 * F-216-T04: a file's two texts from the commits of a repository, never from its working files. Git reads its objects
 * only, so no filter, hook or other program the repository names runs.
 */
export async function readFileTexts(
  repoPath: string,
  before: FileAt,
  after: FileAt,
): Promise<{ before: FileText; after: FileText }> {
  // The path is taken as it is written, not as a pattern.
  const env = { ...(await repositoryGitEnvAsync(repoPath)), GIT_LITERAL_PATHSPECS: '1' };
  const git = async (args: string[]) =>
    (await promisify(execFile)('git', args, { cwd: repoPath, env, encoding: 'buffer', maxBuffer: 2 * MAX_TEXT }))
      .stdout;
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
