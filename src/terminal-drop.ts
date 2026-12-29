/**
 * F-174-T04: a file dropped from the Mac on a terminal (docs/decisions/web-terminals.md, section 5). The browser tells
 * only its name, size and date, so the base looks for it where NERV may look, and answers its path quoted for the shell.
 * A file's name is another person's text: one that could act at a prompt is refused, never cleaned.
 */
import type { Dir } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import { answerApart, askApart, NoAnswer, within } from './apart.ts';
import { inside } from './file-names.ts';
import type { TerminalFolder } from './terminal-folders.ts';
import { TerminalRefused } from './terminal-refused.ts';
import type { DropAnswer } from './terminal-view.ts';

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
  /** Searched after the others, those with a higher number last. */
  later?: 1 | 2;
}

/** More than this is no choice for a person. */
const MAX_FOUND = 8;
const MAX_ENTRIES = 100_000;
const MAX_MS = 3000;
const FOLDER_MS = 1000;
const CHILD_FLAG = '--nerv-drop-search';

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

/**
 * The terminal's own folder, Desktop and Downloads, then the listed repositories, and last Documents, which can be
 * large; of the home folder only the files in it.
 */
export function dropRoots(folders: readonly TerminalFolder[], own: { path: string }): DropRoot[] {
  const home = folders.find((f) => f.id === 'home')?.path;
  return [
    { path: own.path, ...(own.path === home && { flat: true as const }) },
    ...(home ? ['Desktop', 'Downloads'].map((name) => ({ path: join(home, name) })) : []),
    ...folders
      .filter((f) => f.readOnly && !f.id.startsWith('install/'))
      .map(({ path }) => ({ path, later: 1 as const })),
    ...(home ? [{ path: join(home, 'Documents'), later: 2 as const }] : []),
  ];
}

/** The browser cuts the date to a whole millisecond, Safari to a whole second (B-642). */
const sameDate = (disk: number, said: number): boolean =>
  Math.abs(disk - said) < 2 || (said % 1000 === 0 && Math.floor(disk / 1000) * 1000 === said);

/**
 * What is said of the silent folders, at most five. `asks` when one is a folder that macOS opens only after the owner's
 * yes: it holds the read while it asks (B-642).
 */
export function saidSilent(silent: readonly string[], platform = process.platform): { silent: string[]; asks?: true } {
  const asks = ['~/Desktop', '~/Downloads', '~/Documents'].some((path) => silent.includes(path));
  return { silent: silent.slice(0, 5), ...(platform === 'darwin' && asks && { asks }) };
}

export interface DropSearch {
  paths: string[];
  /** It stopped before the end. */
  partial: boolean;
  /** Folders that macOS did not let NERV read. */
  unread: string[];
  /** Folders that did not answer in their time; only these were left out for it. */
  silent: string[];
}

/**
 * Looks near each top first, follows no link and enters no closed folder. The folders are searched side by side, so one
 * that does not answer takes no time from the others; the repositories after the terminal's folder, Desktop and
 * Downloads, and Documents last. A read that is held holds a thread, so the service runs this in a process of its own (`searchDropped`).
 */
export async function findDropped(
  file: DroppedFile,
  roots: readonly DropRoot[],
  limit: {
    entries?: number;
    ms?: number;
    open?: (path: string) => Promise<Dir>;
    /** Known not to answer now. */
    skip?: readonly string[];
  } = {},
): Promise<DropSearch> {
  const name = file.name.normalize('NFC');
  const ms = limit.ms ?? MAX_MS;
  const end = Date.now() + ms;
  const open = limit.open ?? opendir;
  let left = limit.entries ?? MAX_ENTRIES;
  let partial = false;
  /** Each path with the place of its root, so the answer keeps their order whichever folder answers first. */
  const paths = new Map<string, number>();
  const unread = new Set<string>();
  const silent = new Set<string>();
  const seen = new Set<string>();
  const read = <T>(folder: string, ask: () => Promise<T>): Promise<T> =>
    limit.skip?.includes(folder) ? Promise.reject(new NoAnswer()) : within(FOLDER_MS, ask());
  const missed = (folder: string, e: unknown) => {
    if (e instanceof NoAnswer) silent.add(folder);
    else if (['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) unread.add(folder);
    // Else a folder that is not there, or went away meanwhile.
  };

  const look = async (root: DropRoot): Promise<void> => {
    const folders: string[] = [];
    try {
      const path = await read(root.path, () => realpath(root.path));
      if (!isClosed(path)) folders.push(path);
    } catch (e) {
      missed(root.path, e);
    }
    for (const path of folders) {
      if (partial) return;
      // A flat folder does not stand in for a full look at the same one.
      if (seen.has(path)) continue;
      if (!root.flat) seen.add(path);
      let dir: Dir | undefined;
      try {
        dir = await read(path, () => open(path));
        for (let entry; (entry = await read(path, () => dir!.read()));) {
          if (partial || left-- <= 0) {
            partial = true;
            return;
          }
          if (closed(entry.name)) continue;
          const at = join(path, entry.name);
          if (entry.isDirectory()) {
            if (!root.flat) folders.push(at);
          } else if (entry.isFile() && entry.name.normalize('NFC') === name && !paths.has(at)) {
            const is = await read(path, () => lstat(at).catch(() => undefined));
            if (is?.size !== file.size || !sameDate(is.mtimeMs, file.modified)) continue;
            if (paths.size === MAX_FOUND) partial = true;
            else paths.set(at, roots.indexOf(root));
          }
        }
      } catch (e) {
        missed(path, e);
      } finally {
        void dir?.close().catch(() => {});
      }
    }
  };

  if (!closed(name))
    for (const group of [undefined, 1, 2].map((when) => roots.filter((r) => r.later === when))) {
      const looked = Promise.all(group.map(look));
      await within(end - Date.now(), looked).catch(() => (partial = true));
      if (partial) break;
    }
  const inOrder = [...paths].sort(([, a], [, b]) => a - b).map(([path]) => path);
  return { paths: inOrder, partial, unread: [...unread], silent: [...silent] };
}

/**
 * Folders that did not answer, left out for a moment, so many files dropped together wait for them once; and for as long
 * as the search's process lives: a dead disk can hold even a killed one.
 */
const held = new Set<string>();
const AGAIN_MS = 5000;
let turn: Promise<unknown> = Promise.resolve();

/**
 * The same in a process that is ended with the search, so no folder can hold a thread of the service. One at a time.
 * `home` comes back in the form the paths have: Windows has a short and a long name for one folder.
 */
export function searchDropped(
  file: DroppedFile,
  roots: readonly DropRoot[],
  home: string,
  { execArgv = [], againMs = AGAIN_MS }: { execArgv?: string[]; againMs?: number } = {},
): Promise<DropSearch & { home: string }> {
  const search = async () => {
    const skip = [...held];
    const { answer, gone } = askApart<DropSearch & { home: string }>(
      import.meta.url,
      CHILD_FLAG,
      { file, roots, home, skip },
      // Every folder may hold a thread for each second of the search, and home one more.
      { ms: MAX_MS, threads: (roots.length + 1) * 4, execArgv },
    );
    const result = await answer;
    const asked = result.silent.filter((path) => !skip.includes(path));
    for (const path of asked) held.add(path);
    const forget = () => asked.forEach((path) => held.delete(path));
    void gone.then(() => setTimeout(forget, againMs).unref());
    return result;
  };
  const mine = turn.then(search);
  turn = mine.catch(() => {});
  return mine;
}

/** What the page hears of a dropped file: where it lies, each place quoted for `shell`. `own` is the home folder. */
export async function answerDropped(
  file: DroppedFile,
  roots: readonly DropRoot[],
  own: string,
  shell: string,
): Promise<DropAnswer> {
  const { paths, partial, unread, silent, home } = await searchDropped(file, roots, own).catch(() => {
    throw new TerminalRefused(503, 'NERV could not look for the file. Drop it again.');
  });
  const short = (path: string) => {
    // A folder that did not answer keeps the name it was asked by.
    const base = [home, own].find((h) => inside(path, h));
    return base === undefined ? path : `~${path.slice(base.length)}`;
  };
  const found = paths.flatMap((path) => {
    const quoted = quotePath(path, shell);
    return quoted === undefined ? [] : [{ label: short(path), text: `${quoted} ` }];
  });
  return {
    found,
    partial,
    unread: unread.slice(0, 3).map(short),
    ...saidSilent(silent.map(short)),
    unsafe: found.length < paths.length,
  };
}

/** F-174-T26: the whole path of a file on another computer, or undefined. It is only quoted: nothing is looked for. */
export function readRemotePath(input: Record<string, unknown>): string | undefined {
  const { path } = input;
  if (Object.keys(input).join() !== 'path' || typeof path !== 'string') return undefined;
  return path.startsWith('/') && path.length <= 5000 ? path : undefined;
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

answerApart<{ file: DroppedFile; roots: DropRoot[]; home: string; skip: string[] }>(
  CHILD_FLAG,
  async ({ file, roots, home, skip }) => {
    const [at, found] = await Promise.all([
      within(FOLDER_MS, realpath(home)).catch(() => home),
      findDropped(file, roots, { skip }),
    ]);
    return { ...found, home: at };
  },
);
