/**
 * B-655: selects a file or folder in Finder on this Mac, for a path that NERV itself does not show. Always with `-R`:
 * without it `open` starts an app, a script or whatever opens the file.
 */
import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';

type Start = (program: string, args: string[]) => Promise<void>;
const run: Start = (program, args) =>
  new Promise((done, fail) => {
    execFile(program, args, { timeout: 5000 }, (e) => (e ? fail(e) : done()));
  });

/** `path` is a real path; one that starts with a dash is not absolute, so none can be taken for an option. */
export async function selectInFinder(path: string, start: Start = run): Promise<void> {
  if (!isAbsolute(path) || path.includes('\0')) throw new Error('Not a full path.');
  await start('/usr/bin/open', ['-R', path]);
}

/** Only a Mac has one. */
export const finderOf = (platform: NodeJS.Platform): ((path: string) => Promise<void>) | undefined =>
  platform === 'darwin' ? selectInFinder : undefined;
