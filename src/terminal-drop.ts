/**
 * F-174-T04: a file dropped from the Mac on a terminal (docs/decisions/web-terminals.md, section 5). The browser tells
 * only its name, size and date, so the base looks for it where NERV may look, and answers its path quoted for the shell.
 * A file's name is another person's text: one that could act at a prompt is refused, never cleaned.
 */
import type { Dirent } from 'node:fs';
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

/** Control characters, line and paragraph separators, marks that reorder the line, and what is no text at all. */
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffd]/u;
const PLAIN = /^[A-Za-z0-9/._-]+$/;

/** The path as one word of this shell, or undefined when it cannot be written safely. */
export function quotePath(path: string, shell: string): string | undefined {
  if (!isAbsolute(path) || UNSAFE.test(path)) return undefined;
  switch (basename(shell)) {
    case 'sh':
    case 'bash':
    case 'dash':
    case 'ksh':
    case 'zsh':
      return `'${path.replaceAll("'", "'\\''")}'`;
    case 'fish':
      return `'${path.replaceAll(/[\\']/g, '\\$&')}'`;
    default:
      // csh, for one, expands "!" inside quotes too.
      return PLAIN.test(path) ? path : undefined;
  }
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

/** Looks near the top first, follows no link and enters no closed folder; `partial` when it stopped before the end. */
export async function findDropped(
  file: DroppedFile,
  roots: readonly DropRoot[],
  limit: { entries?: number; ms?: number } = {},
): Promise<{ paths: string[]; partial: boolean }> {
  const name = file.name.normalize('NFC');
  const end = Date.now() + (limit.ms ?? MAX_MS);
  let left = limit.entries ?? MAX_ENTRIES;
  const paths = new Set<string>();
  if (closed(name)) return { paths: [], partial: false };
  const folders: DropRoot[] = [];
  for (const root of roots) {
    const path = await realpath(root.path).catch(() => undefined);
    if (path && !isClosed(path)) folders.push({ ...root, path });
  }
  const seen = new Set<string>();
  for (const { path, flat } of folders) {
    // A flat folder does not stand in for a full look at the same one.
    if (seen.has(path)) continue;
    if (!flat) seen.add(path);
    const entries = await opendir(path).catch(() => undefined);
    if (!entries) continue;
    try {
      for await (const entry of entries as AsyncIterable<Dirent>) {
        if (left-- <= 0 || Date.now() > end) return { paths: [...paths], partial: true };
        if (closed(entry.name)) continue;
        const at = join(path, entry.name);
        if (entry.isDirectory()) {
          if (!flat) folders.push({ path: at });
        } else if (entry.isFile() && entry.name.normalize('NFC') === name && !paths.has(at)) {
          const is = await lstat(at).catch(() => undefined);
          // The browser cuts the date to a whole millisecond.
          if (is?.size !== file.size || Math.abs(is.mtimeMs - file.modified) >= 2) continue;
          if (paths.size === MAX_FOUND) return { paths: [...paths], partial: true };
          paths.add(at);
        }
      }
    } catch {
      // A folder that went away, or that macOS does not let NERV read.
    }
  }
  return { paths: [...paths], partial: false };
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
