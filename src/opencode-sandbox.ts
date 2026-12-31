import { existsSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import { jobGitDirs } from './coding-job-git-env.ts';

/**
 * B-491-T02: opencode has no sandbox of its own, so its command starts under the operating system's: every write to the
 * repository's own `.git` (hooks, refs, packed-refs, info, objects) is denied, whatever path the code writes by. The job's
 * git writes go to a Git folder of its own (B-491-T01), so nothing the job needs is denied. B-651-T01: NERV's own data
 * folder is closed the same way, as it is to every other agent's job.
 */
const SEATBELT = '/usr/bin/sandbox-exec';

const onPath = (name: string, path: string) =>
  path
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, name))
    .find((p) => existsSync(p));

/** Every folder above `path`, the nearest first; the root itself cannot be moved. */
function foldersAbove(path: string): string[] {
  const above = dirname(path);
  return above === dirname(above) ? [] : [above, ...foldersAbove(above)];
}

/**
 * How an opencode job in `worktree` starts: denied the `.git` of its repository. A folder that is no job's, and has no
 * Git folder lent, has no repository to guard; a job's folder is guarded even when its own `.git` file is gone.
 */
export function opencodeStart(
  worktree: string,
  lent: boolean,
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  path = process.env.PATH ?? '',
  dataDir?: string,
): [string, string[]] {
  if (!lent && !basename(worktree).startsWith('job-')) return [file, [...args]];
  try {
    const denied = [jobGitDirs(worktree).common, ...(dataDir && existsSync(dataDir) ? [realpathSync(dataDir)] : [])];
    return sandboxedStart(denied, file, args, platform, path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(`setup: opencode is not installed or not on PATH (${file})`);
    throw new Error(`setup: opencode has no sandbox here: ${e instanceof Error ? e.message : e}`);
  }
}

/** The command that starts `file` with `args`, unable to write under any of `closed`; throws where the system has no sandbox. */
export function sandboxedStart(
  closed: string | readonly string[],
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  path = process.env.PATH ?? '',
): [string, string[]] {
  const denied = [closed].flat();
  // The sandbox's own program would start, and fail with words of its own.
  if (isAbsolute(file) ? !existsSync(file) : !file.includes('/') && !onPath(file, path))
    throw Object.assign(new Error(`${file} is not there`), { code: 'ENOENT' });
  if (platform === 'darwin') {
    if (!existsSync(SEATBELT)) throw new Error(`${SEATBELT} is missing`);
    // A path as a Scheme string: a backslash or a quote in it is escaped, so it cannot end the string.
    const quoted = (p: string) => `"${p.replace(/[\\"]/g, '\\$&')}"`;
    // The rule goes by path, so the folders above keep their names too.
    const above = [...new Set(denied.flatMap(foldersAbove))].map((p) => `(literal ${quoted(p)})`);
    const profile =
      `(version 1)(allow default)(deny file-write* ${denied.map((p) => `(subpath ${quoted(p)})`).join(' ')})` +
      (above.length ? `(deny file-write-unlink ${above.join(' ')})` : '');
    return [SEATBELT, ['-p', profile, file, ...args]];
  }
  if (platform === 'linux') {
    const bwrap = onPath('bwrap', path);
    if (!bwrap) throw new Error('bubblewrap (bwrap) is not installed');
    return [bwrap, ['--dev-bind', '/', '/', ...denied.flatMap((p) => ['--ro-bind', p, p]), '--', file, ...args]];
  }
  throw new Error(`there is no sandbox for ${platform}`);
}
