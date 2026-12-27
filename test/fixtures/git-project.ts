/** F-174-T16: an invented project with a bare repository as its origin and a worktree, all in one temporary folder. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitFolders } from '../../src/git-panel.ts';

export const run = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();

export interface GitProject {
  root: string;
  home: string;
  origin: string;
  primary: string;
  /** The worktree `lane`, on the branch `work`. */
  lane: string;
  put: (path: string, text: string) => void;
  /** A commit on `branch` at the origin, made elsewhere. */
  elsewhere: (branch: string, file: string, text: string) => void;
  worktree: (name: string, ...args: string[]) => string;
  folders: () => ReturnType<typeof gitFolders>;
  remove: () => void;
}

/** `home` becomes this process's own, so that no setting of the machine's git counts; `remove` puts the old one back. */
export function gitProject(): GitProject {
  // Native: on Windows the temporary folder may come with a short name (RUNNER~1), and git writes the long one.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-git-panel-')));
  const home = join(root, 'home');
  const origin = join(root, 'origin.git');
  const primary = join(root, 'relay');
  mkdirSync(home);
  const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  writeFileSync(
    join(home, '.gitconfig'),
    '[user]\n\tname = Test\n\temail = test@example.invalid\n[core]\n\tautocrlf = false\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n',
  );
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', primary]);
  run(primary, 'remote', 'add', 'origin', origin);
  put(join(primary, 'a.txt'), 'one\n');
  put(join(primary, 'b.txt'), 'one\n');
  run(primary, 'add', '-A');
  run(primary, 'commit', '-qm', 'first');
  run(primary, 'push', '-q', 'origin', 'main');
  const worktree = (name: string, ...args: string[]) => {
    const path = join(root, 'relay.worktrees', name);
    run(primary, '-c', 'branch.autoSetupMerge=false', 'worktree', 'add', '-q', ...args, path, 'origin/main');
    return path;
  };
  const lane = worktree('lane', '-b', 'work');
  let clones = 0;
  return {
    root,
    home,
    origin,
    primary,
    lane,
    put,
    elsewhere: (branch, file, text) => {
      const other = join(root, `other-${clones++}`);
      execFileSync('git', ['clone', '-q', origin, other], { stdio: 'pipe' });
      const known = run(other, 'branch', '-r').includes(`origin/${branch}`);
      run(other, 'checkout', '-q', '-B', branch, known ? `origin/${branch}` : 'origin/main');
      put(join(other, file), text);
      run(other, 'add', '-A');
      run(other, 'commit', '-qm', `elsewhere ${file}`);
      run(other, 'push', '-q', 'origin', branch);
    },
    worktree,
    folders: () =>
      gitFolders({ home, repos: [{ id: 'relay', localPath: primary, defaultBranch: 'main' }], installs: [] }),
    remove: () => {
      if (before.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = before.HOME;
      if (before.XDG_CONFIG_HOME !== undefined) process.env.XDG_CONFIG_HOME = before.XDG_CONFIG_HOME;
      rmSync(root, { recursive: true, force: true });
    },
  };
}
