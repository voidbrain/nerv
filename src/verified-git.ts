import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';

/**
 * Git reads that are certain (B-392, B-436-T15): each object must hash to its name, and every other answer throws. That
 * something is not there is said only from a folder list read this way.
 */
export interface GitRead {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}
export type ObjectType = 'commit' | 'tree' | 'blob';
export interface TreeEntry {
  mode: string;
  id: string;
}

/** Git options for every read NERV does in a repository a job touched: no fsmonitor, no automatic maintenance. */
export const GIT_GUARD = ['-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0'];

const MAX = 64 * 1024 * 1024;
const FOLDER = '40000';
/** Folder, files (100664 in old commits), link, submodule: git takes other spellings too, but writes none. */
const MODES = new Set([FOLDER, '100644', '100664', '100755', '120000', '160000']);

/** One object, read in a child process the event loop does not wait for (B-436-T13). */
export async function verifiedObject(git: GitRead, type: ObjectType, id: string): Promise<Buffer> {
  const { cwd, signal } = git;
  const env = { ...git.env, GIT_NO_REPLACE_OBJECTS: '1' };
  const raw = await new Promise<Buffer>((done, fail) => {
    const options = { cwd, env, encoding: 'buffer', maxBuffer: MAX, ...(signal ? { signal } : {}) } as const;
    execFile('git', [...GIT_GUARD, 'cat-file', type, id], options, (e, out) => (e ? fail(e) : done(out)));
  });
  const hash = createHash(id.length === 64 ? 'sha256' : 'sha1')
    .update(`${type} ${raw.length}\0`)
    .update(raw);
  if (hash.digest('hex') !== id) throw new Error(`${id} does not match its content`);
  return raw;
}

/** The name of a commit's root folder. */
export async function rootTree(git: GitRead, commit: string): Promise<string> {
  const tree = /^tree ([0-9a-f]+)\n/.exec((await verifiedObject(git, 'commit', commit)).toString('utf8'))?.[1];
  if (!tree) throw new Error(`${commit} names no tree`);
  return tree;
}

/** What one folder holds, by name. A list that git would not write throws. */
export async function readTree(git: GitRead, id: string): Promise<Map<string, TreeEntry>> {
  const raw = await verifiedObject(git, 'tree', id);
  const size = id.length / 2;
  const entries = new Map<string, TreeEntry>();
  for (let i = 0; i < raw.length;) {
    const space = raw.indexOf(0x20, i);
    const nul = raw.indexOf(0, space);
    const name = raw.subarray(space + 1, nul).toString('utf8');
    const end = nul + 1 + size;
    if (space < i || nul < space || end > raw.length) throw new Error(`${id} is no list of files`);
    if (['', '.', '..'].includes(name) || name.includes('/') || entries.has(name))
      throw new Error(`${id} has a name git does not write`);
    const mode = raw.subarray(i, space).toString();
    if (!MODES.has(mode)) throw new Error(`${id} has a mode git does not write`);
    entries.set(name, { mode, id: raw.subarray(nul + 1, end).toString('hex') });
    i = end;
  }
  return entries;
}

/** The paths that differ between two commits, as `git diff --no-renames --name-only` lists them, submodules too. */
export async function changedPaths(git: GitRead, before: string, after: string): Promise<string[]> {
  const paths: string[] = [];
  const folder = (e: TreeEntry | undefined) => (e?.mode === FOLDER ? e.id : null);
  const compare = async (a: string | null, b: string | null, at: string): Promise<void> => {
    if (a === b) return;
    const none = new Map<string, TreeEntry>();
    const [old, now] = await Promise.all([a ? readTree(git, a) : none, b ? readTree(git, b) : none]);
    for (const name of new Set([...old.keys(), ...now.keys()])) {
      const [was, is] = [old.get(name), now.get(name)];
      if (was?.mode === is?.mode && was?.id === is?.id) continue;
      if ((was && !folder(was)) || (is && !folder(is))) paths.push(at + name);
      await compare(folder(was), folder(is), `${at}${name}/`);
    }
  };
  const [a, b] = await Promise.all([rootTree(git, before), rootTree(git, after)]);
  await compare(a, b, '');
  return paths;
}

/** What a folder of a commit holds, by name; nothing when the commit has no such folder. */
export async function folderAt(git: GitRead, commit: string, path: string): Promise<Map<string, TreeEntry>> {
  let entries = await readTree(git, await rootTree(git, commit));
  for (const name of path.split('/')) {
    const next = entries.get(name);
    if (next?.mode !== FOLDER) return new Map();
    entries = await readTree(git, next.id);
  }
  return entries;
}

/** A file in a commit's root folder; null when that folder has none of this name. Anything but a plain file throws. */
export async function rootFile(git: GitRead, commit: string, name: string): Promise<string | null> {
  const entry = (await readTree(git, await rootTree(git, commit))).get(name);
  if (!entry) return null;
  if (entry.mode !== '100644') throw new Error(`${name} is no plain file`);
  return (await verifiedObject(git, 'blob', entry.id)).toString('utf8');
}
