/** F-174-T16: what the base tells the Git window of the Coding page, and which action a state allows (src/git-panel.ts). */
export interface GitPlace {
  id: string;
  label: string;
  /** `primary`: the project's own checkout, which stays on its main branch. `job`: a coding job's worktree. */
  kind: 'worktree' | 'primary' | 'job';
}

export interface GitFile {
  /** With secrets hidden; a file is chosen by its place in the list, never by its name. */
  name: string;
  change: 'new' | 'changed' | 'deleted' | 'conflict';
  /** By its name it can hold a key or a password. */
  keys?: true;
  /** Why it cannot be chosen: a filter such as Git LFS keeps it, another repository, or a name NERV cannot pass on. */
  kept?: 'filter' | 'repository' | 'name';
}

export interface GitStatus {
  place: GitPlace;
  /** Null when the worktree stands on a commit and no branch. */
  branch: string | null;
  head: string | null;
  /** The project's main branch. */
  main: string;
  /** The worktree is on a branch that nothing is committed on here. */
  onMain?: true;
  /** A merge, a rebase or the like was started elsewhere and is not finished. */
  underway?: true;
  /** Another repository stands in this one as a submodule: git would work in it too. */
  submodules?: true;
  /** Names this list, so that its files are chosen by their place. */
  list: string;
  files: GitFile[];
  /** How many files changed, listed or not. */
  total: number;
  /** The branch of the same name at the origin, as last fetched; null when there is none. */
  remote: { ahead: number; behind: number } | null;
  /** How many commits it has that the origin's main branch does not, as last fetched; null without one. */
  beyondMain: number | null;
  /** The branches it can switch to, newest first. */
  branches: string[];
}

export const GIT_ACTIONS = ['fetch', 'pull', 'push', 'commit', 'switch', 'branch', 'worktree'] as const;
export type GitAction = (typeof GIT_ACTIONS)[number];
export type GitWhy =
  | 'primary'
  | 'job'
  | 'underway'
  | 'no-branch'
  | 'main'
  | 'nothing'
  | 'behind'
  | 'diverged'
  | 'no-remote'
  | 'submodules';

/** Why an action is closed in this state, or null. The base asks it again with the state it finds itself. */
export function whyNot(action: GitAction, s: GitStatus): GitWhy | null {
  if (action === 'fetch' || action === 'worktree') return null;
  if (s.place.kind !== 'worktree') return s.place.kind;
  if (s.underway) return 'underway';
  if (action !== 'push' && s.submodules) return 'submodules';
  if (action === 'branch') return null;
  if (!s.branch) return 'no-branch';
  if (action === 'switch') return null;
  if (s.onMain) return 'main';
  if (action === 'commit') return s.files.length ? null : 'nothing';
  if (action === 'pull') {
    if (!s.remote) return 'no-remote';
    return s.remote.ahead && s.remote.behind ? 'diverged' : null;
  }
  if (s.remote?.behind) return s.remote.ahead ? 'diverged' : 'behind';
  return (s.remote ? s.remote.ahead : s.beyondMain) === 0 ? 'nothing' : null;
}

/** The longest commit message, and the longest name of a new branch. */
export const MAX_MESSAGE = 5000;
export const MAX_BRANCH = 100;
