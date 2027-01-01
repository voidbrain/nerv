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

/** The text of each file of a commit under `paths`, from one read of Git; none when the project has none of them. */
export async function textsOf(
  clones: string,
  repo: string,
  commit: string,
  ...paths: string[]
): Promise<Map<string, string>> {
  // One read of Git gives every line of every file, each after the file's name.
  const said = await inClone(clones, repo, 'grep', '-z', '-n', '-I', '-e', '', commit, '--', ...paths)
    // It ends with 1 when the project has none of these folders.
    .catch((e: { code?: unknown }) => (e.code === 1 ? '' : Promise.reject(e as Error)));
  const files = new Map<string, string[]>();
  for (const line of said.split('\n')) {
    const [name, , ...rest] = line.split('\0');
    if (!name || !rest.length) continue;
    const path = name.slice(commit.length + 1);
    const lines = files.get(path);
    if (lines) lines.push(rest.join('\0'));
    else files.set(path, [rest.join('\0')]);
  }
  return new Map([...files].map(([path, lines]) => [path, lines.join('\n')]));
}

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
