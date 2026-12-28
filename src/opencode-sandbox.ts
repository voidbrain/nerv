import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * B-491-T02: opencode has no sandbox of its own, so its command starts under the operating system's: every write to the
 * repository's own `.git` (hooks, refs, packed-refs, info, objects) is denied, whatever path the code writes by. The job's
 * git writes go to a Git folder of its own (B-491-T01), so nothing the job needs is denied.
 */
const SEATBELT = '/usr/bin/sandbox-exec';

/** The command that starts `file` with `args`, unable to write under `denied`; throws where the system has no sandbox. */
export function sandboxedStart(
  denied: string,
  file: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  path = process.env.PATH ?? '',
): [string, string[]] {
  if (platform === 'darwin') {
    if (!existsSync(SEATBELT)) throw new Error(`${SEATBELT} is missing`);
    // The path as a Scheme string: a backslash or a quote in it is escaped, so it cannot end the string.
    const quoted = denied.replace(/[\\"]/g, '\\$&');
    return [SEATBELT, ['-p', `(version 1)(allow default)(deny file-write* (subpath "${quoted}"))`, file, ...args]];
  }
  if (platform === 'linux') {
    const bwrap = path
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, 'bwrap'))
      .find((p) => existsSync(p));
    if (!bwrap) throw new Error('bubblewrap (bwrap) is not installed');
    return [bwrap, ['--dev-bind', '/', '/', '--ro-bind', denied, denied, '--', file, ...args]];
  }
  throw new Error(`there is no sandbox for ${platform}`);
}
