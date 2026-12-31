// F-173-T28: where work copies of coding jobs and night runs stand: `jobFolder` in .harness.json, `<project>` the
// repository's folder name, a relative path from the repository, `~/` the home folder; default ../jobs/<project>.
// tools/new.mjs (night) and tools/worktree-sweep.mjs both read it here.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/** The project's settings; {} without a .harness.json. One that cannot be read is an error, never the defaults. */
export function readStamp(root) {
  const file = join(root, '.harness.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8')) ?? {};
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw Error(`${file} cannot be read: ${e.message}`, { cause: e });
  }
}

export function jobFolder(repo) {
  const root = resolve(repo);
  const setting = readStamp(root).jobFolder ?? '../jobs/<project>';
  if (typeof setting !== 'string' || !setting.trim())
    throw Error(`jobFolder in .harness.json is a folder path; found ${JSON.stringify(setting)}`);
  const path = setting.replaceAll('<project>', basename(root));
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(root, path);
}

/** Where a job's copy may stand: the folder of the setting, and <repo>.worktrees, where they stood before 18.5.0. */
export const jobFolders = (repo) => {
  const root = resolve(repo);
  return [jobFolder(root), join(dirname(root), `${basename(root)}.worktrees`)];
};
