/** F-174-T02: the folders a terminal of the Coding page may open in. */
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { inside } from './file-names.ts';

export interface TerminalFolder {
  id: string;
  label: string;
  path: string;
  /** F-174-T29: the guard refuses writes here. */
  readOnly?: true;
  /** The primary checkout of the repository whose worktree this is. */
  repo?: string;
}

const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};
/** The longest folder path and label that the records of a terminal take (src/rpc-schemas.ts). */
export const MAX_FOLDER = 1000;
const MAX_LABEL = 200;
/** A label by its two ends when it is too long. */
export const shortLabel = (label: string): string =>
  label.length <= MAX_LABEL ? label : `${label.slice(0, MAX_LABEL / 2 - 1)}…${label.slice(-MAX_LABEL / 2)}`;
const WORKTREE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Where a terminal may open: the home folder and the worktrees beside each repository (`<repo>.worktrees/<name>`, a
 * coding job's `job-<id>` among them). Then, last and marked, the primary checkouts and the install folders: the guard
 * keeps every terminal from writing there (F-174-T29), and the page never picks one by itself.
 */
export function terminalFolders(options: {
  home: string;
  repos: readonly { id: string; localPath: string }[];
  installs: readonly string[];
}): TerminalFolder[] {
  const guarded = [...options.repos.map((r) => r.localPath), ...options.installs].map((p) => real(p) ?? resolve(p));
  const allowed = (path: string) => !guarded.some((g) => inside(path, g));
  const out: TerminalFolder[] = [];
  const home = real(options.home);
  if (home && allowed(home)) out.push({ id: 'home', label: '~', path: home });
  for (const repo of options.repos) {
    const primary = real(repo.localPath);
    const trees = real(join(dirname(repo.localPath), `${basename(repo.localPath)}.worktrees`));
    if (!primary || !trees) continue;
    for (const name of readdirSync(trees).sort()) {
      const path = join(trees, name);
      if (!WORKTREE.test(name) || !allowed(path) || !isWorktreeOf(path, primary)) continue;
      out.push({ id: `${repo.id}/${name}`, label: `${repo.id} · ${name}`, path, repo: primary });
    }
  }
  const installs = [...new Set(options.installs.flatMap((p) => real(p) ?? []))];
  for (const path of installs)
    out.push({ id: `install/${basename(path)}`, label: basename(path), path, readOnly: true });
  for (const repo of options.repos) {
    const path = real(repo.localPath);
    if (path && !installs.includes(path)) out.push({ id: repo.id, label: repo.id, path, readOnly: true });
  }
  return out;
}

/** A linked worktree's `.git` is a file naming its folder in the repository; a link or a plain folder is not one. */
function isWorktreeOf(path: string, primary: string): boolean {
  try {
    if (!lstatSync(path).isDirectory() || !lstatSync(join(path, '.git')).isFile()) return false;
    const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(join(path, '.git'), 'utf8'))?.[1];
    return gitdir !== undefined && inside(resolve(path, gitdir.trim()), join(primary, '.git', 'worktrees'));
  } catch {
    return false;
  }
}
