import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MAX_TEXT, redactDiff, redactFile } from './coding-job-output.ts';
import { repositoryGitEnvAsync, SUBMODULES_TOO } from './coding-job.ts';

export { MAX_TEXT };

/** One side of a file: its text with secrets hidden, or why there is none. */
export type FileText =
  | { text: string; hidden: boolean }
  | { missing: 'absent' | 'binary' | 'large' | 'link' | 'name' | 'submodule'; size?: number; commit?: string };

/** A file at a commit or a tree. `commit` is a full hash: the caller resolves a branch first. */
export interface FileAt {
  commit: string;
  path: string;
}

/** A changed file between two commits: its line counts, or why its text is not shown and its size before and after. */
export interface ChangedFile {
  path: string;
  /** The name before, of a renamed file. */
  from?: string;
  state: 'added' | 'modified' | 'deleted' | 'renamed';
  added?: number;
  removed?: number;
  /** `name`: the name is not UTF-8, so the file cannot be asked for by it. */
  missing?: 'binary' | 'large' | 'name' | 'submodule';
  /** What it became, when that is not only its text: a program one can run or no longer, a link or a file again. */
  turned?: 'program' | 'plain' | 'link' | 'file';
  /** How many of its changed lines hide a secret value; absent for none, and when the job's text is too much to read. */
  hides?: number;
  before?: number;
  after?: number;
  /** The commit a submodule pointed to before and after, when this entry is one. */
  commits?: { before?: string; after?: string };
}

/** Runs git with these arguments and this input, and gives what it wrote. */
export type RunGit = (args: string[], input?: string) => Promise<Buffer>;

/** Git on a repository's objects, its config not followed where a job could have written it (B-390). */
export async function repositoryGit(repoPath: string): Promise<RunGit> {
  // A path is taken as it is written, not as a pattern.
  const env = { ...(await repositoryGitEnvAsync(repoPath)), GIT_LITERAL_PATHSPECS: '1' };
  const run = promisify(execFile);
  return async (args, input = '') => {
    const done = run('git', args, { cwd: repoPath, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
    // Git can end before it read this (EPIPE); how it ended says what went wrong.
    done.child.stdin!.on('error', () => {}).end(input);
    return (await done).stdout;
  };
}

/** A name Git gave as bytes that are no UTF-8. */
const unreadable = (path: string) => path.includes('\uFFFD');
const LINK = '120000';
const PROGRAM = '100755';
const SUBMODULE = '160000';

/** What a file's kind became, from Git's modes of a file that was there before and is there now. */
export function turnedTo(before: string, after: string): ChangedFile['turned'] {
  if (before === after) return undefined;
  if (after === LINK) return 'link';
  if (before === LINK) return 'file';
  return after === PROGRAM ? 'program' : before === PROGRAM ? 'plain' : undefined;
}

/** How many changed lines of a file's part of a diff hide a value; a hidden one beside them was there before. */
function hiddenLines(diff: string): number {
  const lines = diff.split('\n');
  const shown = redactDiff(diff).text.split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@ '));
  return first < 0 ? 0 : lines.filter((line, i) => i > first && /^[+-]/.test(line) && line !== shown[i]).length;
}

const STATES: Record<string, ChangedFile['state']> = { A: 'added', D: 'deleted', R: 'renamed' };

/** F-216-T04: the files that differ between two commits, in Git's order. Names are as they are: hide them for a page. */
export async function readChangedFiles(repoPath: string, before: string, after: string): Promise<ChangedFile[]> {
  const git = await repositoryGit(repoPath);
  const same = [...SUBMODULES_TOO, '-M', '--no-color', '--no-ext-diff', '--no-textconv', before, after, '--'];
  const parts = (await git(['diff', '--raw', '--no-abbrev', '--numstat', '-z', ...same])).toString().split('\0');
  const files: ChangedFile[] = [];
  const ids: string[] = [];
  const kinds: boolean[] = [];
  const submodules: (ChangedFile['commits'] | undefined)[] = [];
  let at = 0;
  // First a line per file with its state, then a line per file with its counts, in the same order.
  while (parts[at]?.startsWith(':')) {
    const [was, is, before, after, letter] = parts[at++]!.slice(1).split(' ');
    const state = STATES[letter![0]!] ?? 'modified';
    ids.push(before!, after!);
    const from = state === 'renamed' ? { from: parts[at++]! } : {};
    const submodule = was === SUBMODULE || is === SUBMODULE;
    const turned = submodule || state === 'added' || state === 'deleted' ? undefined : turnedTo(was!, is!);
    files.push({ path: parts[at++]!, ...from, state, ...(turned ? { turned } : {}) });
    kinds.push(letter === 'T');
    submodules.push(
      submodule
        ? { ...(was === SUBMODULE ? { before: before! } : {}), ...(is === SUBMODULE ? { after: after! } : {}) }
        : undefined,
    );
  }
  // Each file's two contents, by their object: "<object> blob <bytes>", or no bytes for a side that is absent or a link
  // to another project.
  const sizes = (await git(['cat-file', '--batch-check'], ids.map((id) => id + '\n').join(''))).toString().split('\n');
  for (const [i, file] of files.entries()) {
    const [added, removed] = parts[at++]!.split('\t');
    if (file.from !== undefined) at += 2;
    const bytes = [sizes[2 * i], sizes[2 * i + 1]].map((line) => / blob (\d+)$/.exec(line ?? '')?.[1]);
    const name = unreadable(file.path) || unreadable(file.from ?? '');
    const commits = submodules[i];
    const missing = name
      ? 'name'
      : commits
        ? 'submodule'
        : added === '-'
          ? 'binary'
          : bytes.some((n) => Number(n ?? 0) > MAX_TEXT)
            ? 'large'
            : undefined;
    if (!missing) Object.assign(file, { added: Number(added), removed: Number(removed) });
    else {
      file.missing = missing;
      if (name) continue;
      if (commits) {
        file.commits = commits;
        continue;
      }
      if (bytes[0]) file.before = Number(bytes[0]);
      if (bytes[1]) file.after = Number(bytes[1]);
    }
  }
  // The same files in the same order, a part each; two for one that became a link or a file. A large one has no text.
  let text: string;
  try {
    text = (await git(['-c', `core.bigFileThreshold=${MAX_TEXT + 1}`, 'diff', ...same])).toString();
  } catch (error) {
    // The list is worth more than the words about hidden values: each file still says so when it is open.
    if ((error as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return files;
    throw error;
  }
  // Only after a line's end as Git writes it: a file's own text can have other ones.
  const diffs = text.split(/(?<=\n)(?=diff --git )/).filter(Boolean);
  if (diffs.length !== kinds.reduce((n, two) => n + (two ? 2 : 1), 0))
    throw new Error("Git's list of files and its diff do not match.");
  for (const [i, file] of files.entries()) {
    const own = diffs.splice(0, kinds[i] ? 2 : 1);
    if (file.missing === 'submodule') continue;
    const lines = own.reduce((n, part) => n + hiddenLines(part), 0);
    if (lines) file.hides = lines;
  }
  return files;
}

/**
 * F-216-T04: a file's two texts from the commits of a repository, never from its working files. Git reads its objects
 * only, so no filter, hook or other program the repository names runs. F-174-T32 gives its own `git` and two trees.
 */
export async function readFileTexts(
  repoPath: string,
  before: FileAt,
  after: FileAt,
  own?: RunGit,
): Promise<{ before: FileText; after: FileText }> {
  const git = own ?? (await repositoryGit(repoPath));
  const read = async ({ commit, path }: FileAt): Promise<FileText> => {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new Error('A file is read at a full commit hash.');
    if (path.startsWith('/') || path.endsWith('/') || path.split('/').includes('..'))
      throw new Error('A file is read by its path inside the repository.');
    if (unreadable(path)) return { missing: 'name' };
    const [entry] = (await git(['ls-tree', '-z', '-l', '--full-tree', commit, '--', path])).toString().split('\0');
    const found = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/.exec(entry ?? '');
    if (!found || found[2] === 'tree') return { missing: 'absent' };
    if (found[1] === SUBMODULE && found[2] === 'commit') return { missing: 'submodule', commit: found[3]! };
    // A symlink's text is another path.
    if (found[1] === LINK || found[2] !== 'blob') return { missing: 'link' };
    const size = Number(found[4]);
    if (size > MAX_TEXT) return { missing: 'large', size };
    const data = await git(['cat-file', 'blob', found[3]!]);
    // As git decides it: a zero byte near the start.
    if (data.subarray(0, 8000).includes(0)) return { missing: 'binary', size };
    return redactFile(data.toString('utf8'));
  };
  return { before: await read(before), after: await read(after) };
}
