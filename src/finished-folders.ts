import { openRepository, type GitFolder } from './git-panel.ts';
import { worktrees } from './version-compare.ts';

const AGAIN_MS = 60 * 60_000;
const lines = (text: string): string[] => text.split('\n').filter(Boolean);

/**
 * F-174-T92: the worktrees whose work is in main at the origin and in which nothing waits to be committed. One that
 * stands on a commit of main itself has no work of its own yet and is none of them, and neither is one whose commits
 * were squashed. One after another: a project may have hundreds, and nobody waits for this. `unread` hears each project
 * of which something could not be read.
 */
export async function finishedFolders(
  folders: readonly GitFolder[],
  unread: (repo: string) => void = () => {},
): Promise<string[]> {
  const found: string[] = [];
  const trees = folders.filter((f) => f.kind !== 'primary');
  for (const repo of new Map(trees.map((f) => [f.repo.id, f.repo])).values()) {
    try {
      const primary: GitFolder = { id: repo.id, label: repo.id, path: repo.localPath, kind: 'primary', repo };
      const { own } = await openRepository(primary);
      const main = `refs/remotes/origin/${repo.defaultBranch}`;
      const merged = new Set(lines(await own(['rev-list', main])));
      for (const commit of lines(await own(['rev-list', '--first-parent', main]))) merged.delete(commit);
      const branches = new Map(
        lines(await own(['for-each-ref', '--format=%(objectname) %(refname:strip=2)', 'refs/heads'])).map((line) => {
          const cut = line.indexOf(' ');
          return [line.slice(cut + 1), line.slice(0, cut)];
        }),
      );
      const heads = new Map(
        (await worktrees(repo.localPath)).map(({ path, head }) => [
          path,
          head && ('branch' in head ? branches.get(head.branch) : head.commit),
        ]),
      );
      for (const folder of trees.filter((f) => f.repo.id === repo.id && merged.has(heads.get(f.path) ?? '')))
        if (await clean(folder, unread)) found.push(folder.id);
    } catch {
      // Not to be read now: its worktrees keep their place in the list.
      unread(repo.id);
    }
  }
  return found;
}

async function clean(folder: GitFolder, unread: (repo: string) => void): Promise<boolean> {
  try {
    const { here } = await openRepository(folder);
    return !(await here(['--no-optional-locks', 'status', '--porcelain', '--no-renames', '--untracked-files=normal']));
  } catch {
    unread(folder.repo.id);
    return false;
  }
}

/** What was found last; asked for, it is read again beside the page when it is an hour old. */
export class FinishedFolders {
  private found: ReadonlySet<string> = new Set();
  private read: number | undefined;
  private reading = false;
  private readonly look: () => Promise<string[]>;
  private readonly clock: () => number;
  constructor(look: () => Promise<string[]>, clock: () => number = Date.now) {
    this.look = look;
    this.clock = clock;
  }
  now(): ReadonlySet<string> {
    if (!this.reading && (this.read === undefined || this.clock() - this.read >= AGAIN_MS)) void this.again();
    return this.found;
  }
  private async again(): Promise<void> {
    this.reading = true;
    try {
      this.found = new Set(await this.look());
    } catch {
      // The old answer stays.
    } finally {
      this.read = this.clock();
      this.reading = false;
    }
  }
}

/** What was found last among `folders`, for a page that asks often. */
export function finishedNow(folders: () => readonly GitFolder[]): () => ReadonlySet<string> {
  const kept = new FinishedFolders(() => finishedFolders(folders()));
  return () => kept.now();
}
