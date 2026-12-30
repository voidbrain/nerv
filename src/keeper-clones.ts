/** F-256-T12: the live index's clones of every project's main, as the project keepers read them. Plain TypeScript. */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';

/** Where the live index keeps them. */
export const INDEX_CLONES = join(homedir(), '.coordinator-index', 'clones');

/** The name of a repository, as a folder of the clones. */
export const REPOSITORY = /^[a-z][a-z0-9-]{0,39}$/;

/** One Git read of a project's clone. */
export async function inClone(clones: string, repo: string, ...args: string[]): Promise<string> {
  if (!REPOSITORY.test(repo)) throw new Error('The name of a repository is not valid.');
  const { stdout } = await promisify(execFile)('git', ['-C', join(clones, `${repo}.git`), ...args], {
    encoding: 'utf8',
    env: gitCommandEnv(),
    timeout: 20_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** The commit of a project's main in the live index's clone; null when it cannot be read. */
export const mainOf = (clones: string, project: string): Promise<string | null> =>
  inClone(clones, project, 'rev-parse', '--verify', 'refs/heads/main^{commit}').then(
    (out) => out.trim(),
    () => null,
  );

/** Each file of a commit with the check sum of its content. */
export async function filesOf(clones: string, repo: string, commit: string): Promise<Map<string, string>> {
  const out = await inClone(clones, repo, 'ls-tree', '-r', '-z', commit);
  return new Map(
    out
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf('\t');
        return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]!];
      }),
  );
}
