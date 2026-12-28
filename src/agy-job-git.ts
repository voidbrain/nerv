/** B-493-T20 (docs/decisions/coding-jobs.md): the `git` of an agy job's own commands, the only one that finds its repository. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findAgy } from './agy-program.ts';

/** For `lendJobGitFolder`: the job's mark, and the path on which the real git is found. */
export interface HiddenGit {
  mark: { closed: string; open: string };
  path: string;
}

/** Writes that `git` beside the mark, where the job can write nothing, and gives its folder. */
export function makeJobGit({ mark, path }: HiddenGit, worktree: string, gitDir: string): string {
  const git = findAgy(path, 'git');
  if (!git) throw new Error('git is not on PATH');
  const bin = join(mark.open, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), jobGitCommand(git, mark.closed, worktree, gitDir), { mode: 0o755 });
  return bin;
}

/**
 * B-493-T20: the `git` an agy job finds first on its path. In agy's sandbox, which alone cannot read the mark's closed
 * folder, it names the job's Git folder for a call in the worktree that finds no repository of its own there. Anywhere
 * else, so for agy's own process, it is plain git. macOS's sh reads a case in `$(…)` only with both its parentheses.
 */
function jobGitCommand(git: string, closed: string, worktree: string, gitDir: string): string {
  const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
git=${quoted(git)}
plain() { exec "$git" "$@"; }
[ -r ${quoted(join(closed, 'file'))} ] && plain "$@"
[ -n "\${GIT_DIR+set}" ] && plain "$@"
here=$(
  next=
  for word in "$@"; do
    case $next in
      (folder) cd "$word" 2>/dev/null || exit; next=; continue ;;
      (value) next=; continue ;;
    esac
    case $word in
      (-C) next=folder ;;
      (-c | --namespace | --config-env) next=value ;;
      (--git-dir* | --work-tree* | --bare | init | clone) exit ;;
      (-*) ;;
      (*) break ;;
    esac
  done
  case "$(pwd -P)/" in (${quoted(`${worktree}/`)}*) ;; (*) exit ;; esac
  "$git" rev-parse --git-dir >/dev/null 2>&1 || echo job
)
[ "$here" = job ] || plain "$@"
export GIT_DIR=${quoted(gitDir)} GIT_WORK_TREE=${quoted(worktree)}
plain "$@"
`;
}
