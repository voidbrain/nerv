import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

/**
 * B-196, B-199: where gh, git and the coding agents usually live when a service manager's PATH does not list them: the
 * system folders, then the user's own (`~/.local/bin` for Claude's installer, `~/.opencode/bin` for opencode's).
 */
export function toolDirs(home: string | undefined = process.env.HOME): string[] {
  // Linux only: on macOS a look into /home waits for its automounter, 16 to 81 ms each time (B-564-T02).
  const linux = process.platform === 'linux' ? ['/home/linuxbrew/.linuxbrew/bin'] : [];
  const system = ['/opt/homebrew/bin', '/usr/local/bin', ...linux];
  return home ? [...system, join(home, '.local', 'bin'), join(home, '.opencode', 'bin')] : system;
}

/**
 * B-192, B-196: the environment for git and gh commands NERV runs for PRs: NERV's own node directory first on PATH, so a
 * repository hook that runs `node` (the harness push guard) works under a service manager whose PATH has no node, and
 * the known tool folders that exist after it, so `gh` is found when the service's PATH lacks Homebrew.
 */
export function gitCommandEnv(
  base: NodeJS.ProcessEnv = process.env,
  dirs: readonly string[] = toolDirs(base.HOME),
): NodeJS.ProcessEnv {
  // Windows names it Path, and process.env in a worker thread finds a name only letter for letter.
  const name = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const { [name]: path = '', ...rest } = base;
  const listed = path.split(delimiter).filter(Boolean);
  const extra = dirs.filter((d) => !listed.includes(d) && existsSync(d));
  return { ...rest, PATH: [dirname(process.execPath), ...listed, ...extra].join(delimiter) };
}
