/**
 * F-174-T13: the folders and files the Coding page shows, read-only. What may be shown is decided here, on the real path
 * with every link resolved, never on the page:
 * - in a repository or a worktree everything but `.git` and `.env` files;
 * - elsewhere under the owner's home nothing hidden (a name with a dot in front: keys, NERV's data, the sign-ins of
 *   agents and tools) and nothing in a `Library`, where macOS keeps browser profiles and keys;
 * - nothing outside home and the repositories, and never NERV's data or its install folder, wherever they are.
 */
import { constants, type Dir } from 'node:fs';
import { open, opendir, readlink, realpath, stat, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { redactFile } from './coding-job-output.ts';
import { MAX_TEXT } from './file-texts.ts';
import type { FileListing, FilePlace, FileRead } from './files-view.ts';
import { NoAnswer, refusedRead, within } from './slow-folder.ts';

export interface FileRoots {
  home: string;
  /** Repositories and worktrees, named as in the terminals' list. */
  projects: readonly { id: string; label: string; path: string }[];
  /** NERV's own data and install folders. */
  denied: readonly string[];
}

const MAX_LISTED = 1000;
const FOLDER_MS = 1000;
/** macOS: an open fails when any part of the path is a link (sys/fcntl.h; Node names no constant for it). */
const O_NOFOLLOW_ANY = 0x20000000;
const WHY = {
  'not-shown': [403, 'NERV does not show this.'],
  unread: [503, 'This could not be read.'],
  gone: [404, 'It is not there.'],
} as const;

export class FilesRefused extends Error {
  readonly status: number;
  readonly code: keyof typeof WHY;
  constructor(code: keyof typeof WHY) {
    super(WHY[code][1]);
    this.status = WHY[code][0];
    this.code = code;
  }
}
const refusal = (e: unknown): FilesRefused =>
  e instanceof FilesRefused ? e : new FilesRefused(refusedRead(e) || e instanceof NoAnswer ? 'unread' : 'gone');

/** The disks here do not tell capitals apart, so no comparison does. */
const inside = (path: string, folder: string): boolean =>
  (path + sep).toLowerCase().startsWith((folder + sep).toLowerCase());
const names = (path: string, folder: string): string[] =>
  relative(folder.toLowerCase(), path.toLowerCase()).split(sep).filter(Boolean);
const closed = (parts: string[]): boolean => parts.some((n) => n.startsWith('.') || n === 'library');

interface Known {
  home: string;
  projects: string[];
  denied: string[];
}

async function known(roots: FileRoots): Promise<Known> {
  const real = (path: string) => within(FOLDER_MS, path, () => realpath(path)).catch(() => undefined);
  const all = async (paths: readonly string[]) =>
    (await Promise.all(paths.map(real))).filter((p): p is string => p !== undefined);
  const home = (await real(roots.home)) ?? roots.home;
  return {
    home,
    // One in a hidden folder, or above home, would open what is closed there.
    projects: (await all(roots.projects.map((p) => p.path))).filter(
      (p) => !inside(home, p) && !(inside(p, home) && closed(names(p, home))),
    ),
    // Also one that cannot be found now stays closed.
    denied: [...roots.denied, ...(await all(roots.denied))],
  };
}

function shown(path: string, k: Known): boolean {
  if (k.denied.some((d) => inside(path, d))) return false;
  const project = k.projects.filter((p) => inside(path, p)).sort((a, b) => b.length - a.length)[0];
  if (project) return !names(path, project).some((n) => n === '.git' || n.startsWith('.env'));
  return inside(path, k.home) && !closed(names(path, k.home));
}

/** The top of the tree. Nothing is read here: a look at Desktop alone can make macOS ask the owner. */
export const filePlaces = (roots: FileRoots): FilePlace[] => [
  ...roots.projects.map(({ id, label }) => ({ id: `project:${id}`, label, group: 'projects' as const })),
  { id: 'desktop', label: 'Desktop' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'home', label: '~' },
];

function placePath(roots: FileRoots, place: unknown): string {
  if (place === 'desktop') return join(roots.home, 'Desktop');
  if (place === 'downloads') return join(roots.home, 'Downloads');
  if (place === 'home') return roots.home;
  const project = roots.projects.find((p) => `project:${p.id}` === place);
  if (!project) throw new FilesRefused('gone');
  return project.path;
}

/** The real path of what the page asks for, when it may be shown. */
async function resolved(roots: FileRoots, input: Record<string, unknown>): Promise<{ path: string; k: Known }> {
  const { place, path: asked } = input;
  if (typeof asked !== 'string' || asked.length > 4096 || asked.includes('\0') || isAbsolute(asked))
    throw new FilesRefused('not-shown');
  if (asked.split(/[\\/]/).includes('..')) throw new FilesRefused('not-shown');
  const at = join(placePath(roots, place), asked);
  const k = await known(roots);
  try {
    const path = await within(FOLDER_MS, at, () => realpath(at));
    if (!shown(path, k)) throw new FilesRefused('not-shown');
    return { path, k };
  } catch (e) {
    throw refusal(e);
  }
}

/** One folder's entries, folders first. What is not shown is left out. */
export async function listFolder(
  roots: FileRoots,
  input: Record<string, unknown>,
  openFolder: (path: string) => Promise<Dir> = (path) => opendir(path),
): Promise<FileListing> {
  const { path, k } = await resolved(roots, input);
  const entries: FileListing['entries'] = [];
  let more = false;
  let dir: Dir | undefined;
  try {
    dir = await within(
      FOLDER_MS,
      path,
      () => openFolder(path),
      (late) => late.close(),
    );
    for (let e; (e = await within(FOLDER_MS, path, () => dir!.read())); ) {
      const at = join(path, e.name);
      if (!shown(at, k)) continue;
      if (entries.length === MAX_LISTED) {
        more = true;
        break;
      }
      // A link shows as what it leads to, when that may be shown itself.
      const is = e.isSymbolicLink()
        ? await within(FOLDER_MS, at, async () => {
            const target = await realpath(at);
            return shown(target, k) ? stat(target) : undefined;
          }).catch(() => undefined)
        : e;
      if (is?.isDirectory()) entries.push({ name: e.name, kind: 'folder' });
      else if (is?.isFile()) entries.push({ name: e.name, kind: 'file' });
    }
    // A folder swapped for a link meanwhile would have listed another one.
    if ((await within(FOLDER_MS, path, () => realpath(path))) !== path) throw new FilesRefused('gone');
  } catch (e) {
    throw refusal(e);
  } finally {
    void dir?.close().catch(() => {});
  }
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name, 'en', { numeric: true }) : a.kind === 'folder' ? -1 : 1,
  );
  return { entries, more };
}

/** Opens a real path with no link followed anywhere in it, and never waits on a pipe. */
async function openReal(path: string): Promise<FileHandle> {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
  const file = await open(path, process.platform === 'darwin' ? constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY : flags);
  if (process.platform !== 'linux' || (await readlink(`/proc/self/fd/${file.fd}`)) === path) return file;
  await file.close();
  throw new FilesRefused('gone');
}

/** A file's text with its secrets hidden, or why there is none. */
export async function readShownFile(roots: FileRoots, input: Record<string, unknown>): Promise<FileRead> {
  const { path } = await resolved(roots, input);
  const name = basename(path);
  try {
    return await within(FOLDER_MS, path, async (): Promise<FileRead> => {
      const file = await openReal(path);
      try {
        const info = await file.stat();
        if (!info.isFile()) return { name, missing: 'binary' };
        const { size } = info;
        if (size > MAX_TEXT) return { name, missing: 'large', size };
        const bytes = Buffer.alloc(size);
        let read = 0;
        for (let n = -1; n !== 0 && read < size; read += n)
          n = (await file.read(bytes, read, size - read, read)).bytesRead;
        const text = readable(bytes.subarray(0, read));
        return text === undefined ? { name, missing: 'binary', size } : { name, ...redactFile(text) };
      } finally {
        await file.close();
      }
    });
  } catch (e) {
    throw refusal(e);
  }
}

function readable(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
