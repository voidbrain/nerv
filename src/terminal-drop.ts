/**
 * F-174-T04: a file dropped from the Mac on a terminal (docs/decisions/web-terminals.md, section 5). The browser tells
 * only its name, size and date, so the base looks for it where NERV may look, and answers its path quoted for the shell.
 * A file's name is another person's text: one that could act at a prompt is refused, never cleaned.
 */
import type { Dir } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import type { TerminalFolder } from './terminals.ts';

export interface DroppedFile {
  name: string;
  size: number;
  /** Milliseconds, as the browser's `lastModified`. */
  modified: number;
}
export interface DropRoot {
  path: string;
  /** Only the files directly in it. */
  flat?: true;
}

/** More than this is no choice for a person. */
const MAX_FOUND = 8;
const MAX_ENTRIES = 100_000;
const MAX_MS = 3000;
const FOLDER_MS = 1000;

/** Control characters, line and paragraph separators, signs nobody sees or that reorder the line, and what is no text. */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\ufffd]/u;
const SHELLS = ['sh', 'bash', 'dash', 'ksh', 'zsh', 'fish', 'csh', 'tcsh'];
const PLAIN = /^[A-Za-z0-9/._-]+$/;

/**
 * The path as one word, or undefined when it cannot be written safely. One form for every shell, since the owner may have
 * started another in this terminal: fish reads a backslash inside quotes, csh a "!", so each of these and each quote
 * stands outside the quotes with a backslash of its own.
 */
export function quotePath(path: string, shell: string): string | undefined {
  if (!isAbsolute(path) || UNSAFE.test(path)) return undefined;
  if (SHELLS.includes(basename(shell))) return `'${path.replaceAll(/[\\'!]/g, "'\\$&'")}'`;
  return PLAIN.test(path) ? path : undefined;
}

/** Hidden folders hold keys and NERV's own state; `~/Library` the keychains. */
const closed = (name: string): boolean => name.startsWith('.') || name === 'node_modules' || name === 'Library';
const isClosed = (path: string): boolean => path.split(sep).some((part) => part !== '' && closed(part));

/** The terminal's own folder, the listed repositories, Desktop and Downloads; of the home folder only the files in it. */
export function dropRoots(folders: readonly TerminalFolder[], own: { path: string }): DropRoot[] {
  const home = folders.find((f) => f.id === 'home')?.path;
  return [
    { path: own.path, ...(own.path === home && { flat: true as const }) },
    ...(home ? ['Desktop', 'Downloads'].map((name) => ({ path: join(home, name) })) : []),
    ...folders.filter((f) => f.readOnly && !f.id.startsWith('install/')).map(({ path }) => ({ path })),
  ];
}

const real = (path: string): Promise<string> => realpath(path);
const refusedRead = (e: unknown): boolean => ['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
class NoAnswer extends Error {}
/** Folders with a read still held: another one would hold one more of the few threads that read for the whole service. */
const silent = new Set<string>();
const MAX_SILENT = 2;
/** Waits at most this long: macOS holds a read while it asks the owner, a sleeping network disk for minutes. */
async function within<T>(ms: number, folder: string, read: () => Promise<T>, late?: (value: T) => unknown): Promise<T> {
  if (silent.has(folder) || silent.size >= MAX_SILENT) throw new NoAnswer();
  const work = read();
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      silent.add(folder);
      const over = () => silent.delete(folder);
      work.then(late).then(over, over);
      fail(new NoAnswer());
    }, ms);
  });
  return Promise.race([work, gaveUp]).finally(() => clearTimeout(timer));
}

/**
 * Looks near the top first, follows no link and enters no closed folder. `partial` when it stopped before the end;
 * `unread` names the folders that macOS did not let NERV read, or that did not answer.
 */
export async function findDropped(
  file: DroppedFile,
  roots: readonly DropRoot[],
  limit: {
    entries?: number;
    ms?: number;
    folderMs?: number;
    open?: (path: string) => Promise<Dir>;
    resolve?: typeof real;
  } = {},
): Promise<{ paths: string[]; partial: boolean; unread: string[] }> {
  const name = file.name.normalize('NFC');
  const end = Date.now() + (limit.ms ?? MAX_MS);
  const folderMs = limit.folderMs ?? FOLDER_MS;
  const open = limit.open ?? opendir;
  const resolve = limit.resolve ?? real;
  let left = limit.entries ?? MAX_ENTRIES;
  const paths = new Set<string>();
  const unread = new Set<string>();
  const result = (partial: boolean) => ({ paths: [...paths], partial, unread: [...unread] });
  if (closed(name)) return result(false);
  const folders: DropRoot[] = [];
  for (const root of roots) {
    if (Date.now() > end) return result(true);
    try {
      const path = await within(folderMs, root.path, () => resolve(root.path));
      if (!isClosed(path)) folders.push({ ...root, path });
    } catch (e) {
      if (refusedRead(e) || e instanceof NoAnswer) unread.add(root.path);
    }
  }
  const seen = new Set<string>();
  for (const { path, flat } of folders) {
    // A flat folder does not stand in for a full look at the same one.
    if (seen.has(path)) continue;
    if (!flat) seen.add(path);
    if (Date.now() > end) return result(true);
    let dir: Dir | undefined;
    try {
      dir = await within(
        folderMs,
        path,
        () => open(path),
        (late) => late.close(),
      );
      for (let entry; (entry = await within(folderMs, path, () => dir!.read()));) {
        if (left-- <= 0 || Date.now() > end) return result(true);
        if (closed(entry.name)) continue;
        const at = join(path, entry.name);
        if (entry.isDirectory()) {
          if (!flat) folders.push({ path: at });
        } else if (entry.isFile() && entry.name.normalize('NFC') === name && !paths.has(at)) {
          const is = await within(folderMs, path, () => lstat(at).catch(() => undefined));
          // The browser cuts the date to a whole millisecond.
          if (is?.size !== file.size || Math.abs(is.mtimeMs - file.modified) >= 2) continue;
          if (paths.size === MAX_FOUND) return result(true);
          paths.add(at);
        }
      }
    } catch (e) {
      // Else a folder that went away meanwhile.
      if (refusedRead(e) || e instanceof NoAnswer) unread.add(path);
    } finally {
      void dir?.close().catch(() => {});
    }
  }
  return result(false);
}

/** What the page sent, or undefined. */
export function readDropped(input: Record<string, unknown>): DroppedFile | undefined {
  const { name, size, modified } = input;
  if (Object.keys(input).sort().join() !== 'modified,name,size') return undefined;
  if (typeof name !== 'string' || !name || name.length > 255 || name.includes('/') || name === '.' || name === '..')
    return undefined;
  if (!Number.isSafeInteger(size) || (size as number) < 0 || !Number.isSafeInteger(modified)) return undefined;
  return { name, size: size as number, modified: modified as number };
}
