/**
 * B-647-T06: a path that a program printed in a terminal, as the place and the way the Files window knows it by, and a
 * picture's bytes. What may be shown is decided by src/files.ts alone: a printed path opens nothing that the tree hides.
 */
import { realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holdsKeys, inside } from './file-names.ts';
import {
  FilesRefused,
  openReal,
  otherName,
  placePath,
  resolved,
  shownFile,
  type Asked,
  type FileRoots,
} from './files.ts';
import type { FileLinked, FilePicture, LinkTarget } from './files-view.ts';

/** A program that breaks its own lines leaves some readings open: as many as Bricks' terminal gives, with some to spare. */
const MAX_TARGETS = 24;

/** What the page sends: the readings of one printed path, the longest first. */
export function linkTargets(value: unknown): LinkTarget[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_TARGETS) throw new FilesRefused('not-shown');
  return value.map((one: unknown) => {
    const { target, line } = (one ?? {}) as Record<string, unknown>;
    if (typeof target !== 'string' || target.length > 4096) throw new FilesRefused('not-shown');
    return { target, ...(Number.isSafeInteger(line) && (line as number) > 0 && { line: line as number }) };
  });
}

const bare = (host: string): string => host.toLowerCase().replace(/\.(?:local|lan|home)$/, '');
/** The full path a printed one stands for; undefined for one that is not on this Mac. `from`: the folder it was read in. */
function fullPath(target: string, home: string, from?: string): string | undefined {
  if (/^file:/i.test(target)) {
    try {
      const url = new URL(target);
      if (url.host && url.host !== 'localhost' && bare(url.host) !== bare(hostname())) return undefined;
      return fileURLToPath(`file://${url.pathname}`);
    } catch {
      return undefined;
    }
  }
  if (target.startsWith('~/')) return join(home, target.slice(2));
  return isAbsolute(target) ? target : from && join(from, target);
}

/** Where the tree has it: in the innermost project around it, else under the home folder. */
function placed(target: string, roots: FileRoots, from?: string): Asked | undefined {
  const full = fullPath(target, roots.home, from);
  if (!full || full.includes('\0')) return undefined;
  const whole = normalize(full); // It leaves one mark at the end at most.
  const path = whole.length > 1 && whole.endsWith(sep) ? whole.slice(0, -1) : whole;
  const [project] = roots.projects.filter((p) => inside(path, p.path)).sort((a, b) => b.path.length - a.path.length);
  if (!project && !inside(path, roots.home)) return undefined;
  const place = project ? `project:${project.id}` : 'home';
  // The page knows a path by slashes, on Windows too.
  return { place, path: path.slice(placePath(roots, place).length + 1).replaceAll(sep, '/') };
}

/** The first reading that is there and may be shown; a link in the file `from` may start at that file's folder. */
export async function findLinked(roots: FileRoots, targets: readonly LinkTarget[], from?: Asked): Promise<FileLinked> {
  const folder = from && dirname(join(placePath(roots, from.place), from.path));
  const codes = new Set<FilesRefused['code']>();
  for (const { target, line } of targets) {
    const at = placed(target, roots, folder);
    try {
      if (!at) throw new FilesRefused('not-shown');
      const { path } = await resolved(roots, at, 'folder').catch((e: NodeJS.ErrnoException) => {
        // Whether a file of keys is there is not told.
        throw holdsKeys(at.path) && e.code === 'ENOENT' ? new FilesRefused('not-shown') : e;
      });
      if ((await stat(path)).isDirectory()) return { ...at, kind: 'folder' };
      const file = await resolved(roots, at, 'file');
      // Nor is a second name told of a file that would not open by it.
      if (otherName(await stat(file.path), file.path, file.k)) throw new FilesRefused('not-shown');
      return { ...at, kind: 'file', ...(line && { line }) };
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      codes.add(e instanceof FilesRefused ? e.code : code === 'EPERM' || code === 'EACCES' ? 'unread' : 'gone');
    }
  }
  throw new FilesRefused((['unread', 'gone'] as const).find((code) => codes.has(code)) ?? 'not-shown');
}

/** B-655: the real path of the first reading that is there, shown by the tree or not: for Finder, never for the page. */
export async function whereLinked(
  roots: FileRoots,
  targets: readonly LinkTarget[],
  from?: Asked,
): Promise<{ path?: string }> {
  const folder = from && dirname(join(placePath(roots, from.place), from.path));
  for (const { target } of targets) {
    const full = fullPath(target, roots.home, folder);
    const path = full && !full.includes('\0') && (await realpath(full).catch(() => ''));
    if (path) return { path };
  }
  return {};
}

/** The largest picture that opens. */
export const MAX_PICTURE = 10 * 1024 * 1024;
const PICTURES: [type: string, begins: RegExp][] = [
  ['image/png', /^\x89PNG\r\n\x1a\n/],
  ['image/jpeg', /^\xff\xd8\xff/],
  ['image/gif', /^GIF8[79]a/],
  ['image/webp', /^RIFF[^]{4}WEBP/],
];

/** A picture by its first bytes, whatever its name says; its text is not looked for secrets, since it has none. */
export async function readShownPicture(roots: FileRoots, asked: Asked): Promise<FilePicture> {
  const path = await shownFile(roots, asked);
  const { k } = await resolved(roots, asked, 'file');
  const name = basename(path);
  const file = await openReal(path);
  try {
    const info = await file.stat();
    if (!info.isFile()) return { name, missing: 'binary' };
    // Asked again of the open file: it may have been swapped since.
    if (otherName(info, path, k)) throw new FilesRefused('not-shown');
    if (info.size > MAX_PICTURE) return { name, missing: 'large', size: info.size };
    const bytes = Buffer.alloc(info.size);
    let read = 0;
    for (let n = -1; n !== 0 && read < bytes.length; read += n)
      n = (await file.read(bytes, read, bytes.length - read, read)).bytesRead;
    const type = PICTURES.find(([, begins]) => begins.test(bytes.toString('latin1', 0, 16)))?.[0];
    return type
      ? { name, type, data: bytes.toString('base64', 0, read) }
      : { name, missing: 'binary', size: info.size };
  } finally {
    await file.close();
  }
}
