/** F-174-T16: why the Git window does not do what it was asked: in its own words, or as git said it. */
import type { GitWhy } from './git-view.ts';

// Never 502 or 504: to the page they say that NERV itself is gone.
export const WHY = {
  off: [403, 'Git opens only from the dashboard or a paired phone, while terminals are on.'],
  rules: [403, 'Your rules in NERV refuse this.'],
  asked: [400, 'This is not something the Git window asks for.'],
  gone: [404, 'NERV has no such project or worktree.'],
  busy: [409, 'Git is already at work in this project: try again in a moment.'],
  stale: [409, 'Something changed here meanwhile: look at the list again.'],
  primary: [409, "The project's own checkout stays on its main branch, as it is."],
  job: [409, 'This worktree belongs to a coding job.'],
  underway: [409, 'A merge or a rebase is not finished here.'],
  'no-branch': [409, 'This worktree is on no branch: make one first.'],
  main: [409, 'Nothing is committed or pushed on the main branch: make a branch.'],
  nothing: [409, 'There is nothing to do.'],
  behind: [409, 'The branch at the origin has newer commits: pull first.'],
  diverged: [409, 'Both this branch and the one at the origin have commits of their own.'],
  'no-remote': [409, 'This branch is not at the origin.'],
  'no-origin': [409, 'This project has no origin to ask.'],
  settings: [409, "The project's own Git settings hold one that NERV does not know to be harmless."],
  address: [409, 'NERV does not ask an address of this kind.'],
  filter: [409, 'Files here are kept with Git LFS or another filter, which NERV does not run.'],
  partial: [409, 'This is a partial clone: some of its files are only at the origin.'],
  submodules: [409, 'There is a repository inside this one (a submodule), where NERV does not work.'],
  name: [400, 'This is no name for a new branch.'],
  exists: [409, 'There is a branch or a folder with that name already.'],
  message: [400, 'Write what the commit is about.'],
  identity: [409, 'Git does not know your name and e-mail address yet.'],
  overwrites: [409, 'Files changed here are in the way.'],
  rejected: [409, 'The origin did not take the push.'],
  'sign-in': [409, 'The origin did not let NERV in.'],
  offline: [409, 'The origin cannot be reached.'],
  slow: [409, 'Git took too long, so NERV ended it.'],
  large: [409, 'Too much changed here for this window.'],
  failed: [409, 'Git could not do this.'],
} as const satisfies Record<string, readonly [number, string]> & Record<GitWhy, readonly [number, string]>;

export class GitRefused extends Error {
  readonly status: number;
  readonly code: keyof typeof WHY;
  /** What git itself said, with secrets hidden. */
  readonly detail: string | undefined;
  constructor(code: keyof typeof WHY, detail?: string) {
    super(WHY[code][1]);
    this.status = WHY[code][0];
    this.code = code;
    this.detail = detail;
  }
}

/** Git ran and ended with a failure. */
export class GitFailed extends Error {
  readonly exit: number | null;
  readonly said: string;
  constructor(exit: number | null, said: string) {
    super('git failed');
    this.exit = exit;
    this.said = said;
  }
}
