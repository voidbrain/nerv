import { SUBMODULES_TOO } from './coding-job.ts';
import type { CodingJobLocation } from './coding-job-view.ts';
import { redactDiff, redactOutput } from './coding-job-output.ts';
import { readChangedFiles, readFileTexts, repositoryGit, type ChangedFile, type FileText } from './file-texts.ts';

/** F-216-T04: what a job changed: the commit of its branch, and each file since it left the default branch. */
export interface CodingJobChanges {
  /** The commit the job's work started from. */
  base: string;
  head: string;
  files: ChangedFile[];
}

/** B-390: the branch NERV pushes, read as a commit in the repository; never the worktree's own HEAD or files. */
async function commits({ repoPath, branch, baseBranch }: CodingJobLocation): Promise<{ base: string; head: string }> {
  const git = await repositoryGit(repoPath);
  const text = async (args: string[]) => (await git(args)).toString().trim();
  const head = await text(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]);
  return { head, base: await text(['merge-base', `refs/heads/${baseBranch}`, head]) };
}

export async function readCodingJobChanges(job: CodingJobLocation): Promise<CodingJobChanges> {
  const { base, head } = await commits(job);
  const files = await readChangedFiles(job.repoPath, base, head);
  // A name can hold a secret, so the page asks for a file by its place in this list, not by its name.
  return {
    base,
    head,
    files: files.map((f) => ({ ...f, path: redactOutput(f.path), ...(f.from ? { from: redactOutput(f.from) } : {}) })),
  };
}

/** The two texts of the list's `n`th file; `moved` when the job's branch is no longer at the list's commit. */
export async function readCodingJobFile(
  job: CodingJobLocation,
  listed: string,
  n: number,
): Promise<{ before: FileText; after: FileText } | 'moved' | undefined> {
  const { base, head } = await commits(job);
  if (head !== listed) return 'moved';
  const file = (await readChangedFiles(job.repoPath, base, head))[n];
  return (
    file &&
    readFileTexts(job.repoPath, { commit: base, path: file.from ?? file.path }, { commit: head, path: file.path })
  );
}

/**
 * F-216-T13: the change as a git diff with its secrets hidden, of the list's `n`th file or of all of them (null). Files
 * that have no text, or that would take it over `max` characters, are named in `left`.
 */
export async function readCodingJobDiff(
  job: CodingJobLocation,
  listed: string,
  n: number | null,
  max: number,
): Promise<{ base: string; text: string; left: string[] } | 'moved'> {
  const { base, head } = await commits(job);
  if (head !== listed) return 'moved';
  const files = await readChangedFiles(job.repoPath, base, head);
  if (n !== null && !files[n]) throw new Error('No such changed file.');
  const git = await repositoryGit(job.repoPath);
  let text = '';
  const left: string[] = [];
  for (const file of n === null ? files : [files[n]!]) {
    let diff = '';
    // Once the room is used up the other files are not read.
    if ((!file.missing || file.missing === 'submodule') && text.length < max) {
      const paths = file.from === undefined ? [file.path] : [file.from, file.path];
      const options = [...SUBMODULES_TOO, '-M', '--no-color', '--no-ext-diff', '--no-textconv'];
      diff = redactDiff((await git(['diff', ...options, base, head, '--', ...paths])).toString()).text;
    }
    if (diff && text.length + diff.length <= max) text += diff;
    else left.push(redactOutput(file.path));
  }
  return { base, text, left };
}
