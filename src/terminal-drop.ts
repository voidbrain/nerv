/**
 * F-174-T04, B-654: a file or a folder dropped from the Mac on a terminal (docs/decisions/web-terminals.md, section 5).
 * The browser tells only the name, size and date of a file, and the names in a folder, so the base looks for it where NERV
 * may look, and answers its path quoted for the shell. A file's name is another person's text: one that could act at a
 * prompt is refused, never cleaned.
 */
import { execFile } from 'node:child_process';
import type { Dir } from 'node:fs';
import { lstat, opendir, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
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
export interface DroppedFolder {
  name: string;
  /** Names in it, at most `MAX_CHILDREN`, hidden ones left out. */
  children: string[];
  /** They are all there are. */
  whole: boolean;
}
export type Dropped = DroppedFile | DroppedFolder;
export interface DropRoot {
  path: string;
  /** Only what lies directly in it. */
  flat?: true;
  /** A folder of the home folder that a cloud drive may keep in `~/Library`: it opens there too. */
  cloud?: true;
}

/** More than this is no choice for a person. */
const MAX_FOUND = 8;
const MAX_CHILDREN = 30;
const MAX_ENTRIES = 400_000;
/** The whole search, of which Spotlight may take the first part. */
const MAX_MS = 4000;
const SPOTLIGHT_MS = 1500;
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

/** Where macOS keeps the folders of cloud drives, iCloud Drive last. */
const CLOUD_DRIVES = ['CloudStorage', 'Mobile Documents'];

/** The terminal's own folder, Desktop and Downloads, the listed repositories, Documents; matches come in this order. */
export function dropRoots(folders: readonly TerminalFolder[], own: { path: string }): DropRoot[] {
  const home = folders.find((f) => f.id === 'home')?.path;
  const ofHome = (...names: string[]) =>
    home ? names.map((name) => ({ path: join(home, name), cloud: true as const })) : [];
  return [
    { path: own.path, ...(own.path === home && { flat: true as const }) },
    ...ofHome('Desktop', 'Downloads'),
    ...folders.filter((f) => f.readOnly && !f.id.startsWith('install/')).map(({ path }) => ({ path })),
    ...ofHome('Documents'),
  ];
}

/** A folder to look in: where it really is, and the path the owner sees. */
interface Top {
  root: DropRoot;
  at: string;
  as: string;
}
/** `at` is the real path of `root`; undefined when NERV may not look there. */
function topOf(root: DropRoot, at: string): Top | undefined {
  if (!isClosed(at)) return { root, at, as: at };
  return root.cloud && inCloudDrive(dirname(root.path), at) ? { root, at, as: root.path } : undefined;
}
/** Whether `at`, the real path of a folder of `home`, is kept by a cloud drive under `home`'s `Library`, and nothing closed lies beyond the drive's folder. */
export function inCloudDrive(home: string, at: string): boolean {
  const drive = CLOUD_DRIVES.map((name) => join(home, 'Library', name)).find((d) => at !== d && inside(at, d));
  return !!drive && !isClosed(at.slice(drive.length));
}
/** The first of the folders that opens `path`. */
const topFor = (path: string, tops: readonly Top[]): Top | undefined =>
  tops.find(({ root, at }) => {
    const rest = path.slice(at.length);
    return inside(path, at) && !isClosed(rest) && !(root.flat && rest.lastIndexOf(sep) > 0);
  });

/** Spotlight's question for a name: a quote or a wildcard in it stays a letter. */
export const spotlightQuery = (name: string): string =>
  `kMDItemFSName == "${name.replaceAll(/[\\"*?]/g, String.raw`\$&`)}"`;

/** What this Mac's index has under that name, anywhere. No shell reads the name. */
export const askSpotlight = (name: string, ms = SPOTLIGHT_MS): Promise<string[]> =>
  new Promise((done, fail) => {
    execFile(
      '/usr/bin/mdfind',
      ['-0', spotlightQuery(name)],
      { encoding: 'utf8', timeout: ms, killSignal: 'SIGKILL', maxBuffer: 16 << 20 },
      (e, out) => (e ? fail(e) : done(out.split('\0').filter(Boolean))),
    );
  });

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
  /** It is a folder, and another with its name may be the one that was dropped. */
  unsure?: true;
}

/**
 * Asks Spotlight first, when `spotlight` is given; when it has nothing, walks through the folders side by side, each from
 * its top down. So one that does not answer takes no time from the others, and a huge one none of their entries. It
 * follows no link, enters no closed folder and opens no file: opening one would bring it down from a cloud drive. A read
 * that is held holds a thread, so the service runs this in a process of its own (`searchDropped`).
 */
export async function findDropped(
  what: Dropped,
  roots: readonly DropRoot[],
  limit: {
    entries?: number;
    ms?: number;
    open?: (path: string) => Promise<Dir>;
    /** Known not to answer now. */
    skip?: readonly string[];
    spotlight?: (name: string) => Promise<string[]>;
  } = {},
): Promise<DropSearch> {
  const name = what.name.normalize('NFC');
  const end = Date.now() + (limit.ms ?? MAX_MS);
  const open = limit.open ?? opendir;
  let partial = false;
  /** Each real path, and the one the owner sees. */
  const paths = new Map<string, string>();
  const unread = new Set<string>();
  const silent = new Set<string>();
  const read = <T>(folder: string, ask: () => Promise<T>): Promise<T> =>
    limit.skip?.includes(folder) ? Promise.reject(new NoAnswer()) : within(FOLDER_MS, ask());
  const missed = (folder: string, e: unknown): undefined => {
    if (e instanceof NoAnswer) silent.add(folder);
    else if (['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) unread.add(folder);
    // Else a folder that is not there, or went away meanwhile.
  };
  if (closed(name)) return { paths: [], partial, unread: [], silent: [] };

  const asked = roots.map((root) =>
    read(root.path, () => realpath(root.path)).then(
      (at) => topOf(root, at),
      (e: unknown) => missed(root.path, e),
    ),
  );

  const isIt = async (at: string): Promise<boolean> => {
    const is = await lstat(at);
    if ('size' in what) return is.isFile() && is.size === what.size && sameDate(is.mtimeMs, what.modified);
    if (!is.isDirectory()) return false;
    const there = await readdir(at, { withFileTypes: true });
    const all = new Set(there.map((e) => e.name.normalize('NFC')));
    const children = new Set(what.children.map((child) => child.normalize('NFC')));
    // Some browsers leave links out.
    const more = () =>
      there.some((e) => !e.name.startsWith('.') && !e.isSymbolicLink() && !children.has(e.name.normalize('NFC')));
    return [...children].every((child) => all.has(child)) && !(what.whole && more());
  };
  /** Keeps `at` when it is what was dropped; `folder` is where it was seen, for what is said of one that gives no answer. */
  const take = async (at: string, as: string, folder: string): Promise<void> => {
    if (paths.has(at)) return;
    try {
      if (!(await read(folder, () => isIt(at)))) return;
      const same = as === at || (await read(folder, () => realpath(as)).catch(() => '')) === at;
      if (paths.size === MAX_FOUND) partial = true;
      else paths.set(at, same ? as : at);
    } catch (e) {
      missed(folder, e);
    }
  };

  /** Whether one of these is another folder than those found; one that cannot be looked at may be. */
  const another = async (named: readonly string[]): Promise<boolean> => {
    for (const at of named) {
      if (paths.has(at) || basename(at).normalize('NFC') !== name) continue;
      const is = await within(FOLDER_MS, lstat(at)).catch((e: NodeJS.ErrnoException) => e.code !== 'ENOENT');
      if (typeof is === 'boolean' ? is : is.isDirectory()) return true;
    }
    return false;
  };
  /** Whether what it found is certainly what was dropped: of a folder only the name and names in it are known. */
  const index = async (spotlight: (name: string) => Promise<string[]>): Promise<boolean> => {
    const [named, ready] = await Promise.all([spotlight(what.name), Promise.all(asked)]);
    const tops = ready.filter((top) => top !== undefined);
    const mine = named.flatMap((at) => {
      const top = topFor(at, tops);
      return top && basename(at).normalize('NFC') === name ? [{ at, top }] : [];
    });
    mine.sort((a, b) => tops.indexOf(a.top) - tops.indexOf(b.top));
    for (const { at, top } of mine) {
      if (partial || Date.now() > end) return false;
      const as = top.as + at.slice(top.at.length);
      const folder = 'size' in what ? dirname(as) : as;
      if (silent.has(folder) || limit.skip?.includes(top.as)) continue;
      // A link on the way would lead elsewhere.
      const real = await read(folder, () => realpath(at)).catch((e: unknown) => missed(folder, e));
      if (real === at) await take(at, as, folder);
    }
    return 'size' in what || (paths.size === 1 && what.children.length > 0 && !(await another(named)));
  };

  const seen = new Set<string>();
  /** Yields after each entry, so the search can turn to another folder and come back. */
  async function* walk(root: Promise<Top | undefined>): AsyncGenerator<void> {
    const top = await root;
    if (!top) return;
    const { flat } = top.root;
    if (basename(top.as).normalize('NFC') === name && !('size' in what)) await take(top.at, top.as, top.as);
    const folders = [{ at: top.at, as: top.as }];
    for (const folder of folders) {
      // A flat folder does not stand in for a full look at the same one.
      if (seen.has(folder.at)) continue;
      if (!flat) seen.add(folder.at);
      let dir: Dir | undefined;
      try {
        dir = await read(folder.as, () => open(folder.at));
        for (let entry; (entry = await read(folder.as, () => dir!.read())); yield) {
          if (closed(entry.name)) continue;
          const [at, as] = [join(folder.at, entry.name), join(folder.as, entry.name)];
          const named = entry.name.normalize('NFC') === name;
          if (entry.isDirectory()) {
            if (named && !('size' in what)) await take(at, as, as);
            if (!flat) folders.push({ at, as });
          } else if (named && entry.isFile() && 'size' in what) await take(at, as, folder.as);
        }
      } catch (e) {
        missed(folder.as, e);
      } finally {
        void dir?.close().catch(() => {});
      }
    }
  }
  /** Every folder gets an equal share of the entries; what the small ones leave goes to the others, again in equal shares. */
  const walkAll = async (walks: AsyncGenerator<void>[]): Promise<void> => {
    let left = limit.entries ?? MAX_ENTRIES;
    while (walks.length && !partial) {
      if (left <= 0) partial = true;
      const share = Math.ceil(left / walks.length);
      const ended = await Promise.all(
        walks.map(async (one) => {
          for (let i = 0; i < share && !partial; i++, left--) if ((await one.next()).done) return true;
          return false;
        }),
      );
      const over = walks.filter((_, i) => partial || !ended[i]);
      if (partial) for (const one of over) void one.return(undefined);
      walks = over;
    }
  };

  let sure = false;
  if (limit.spotlight) {
    sure = await within(Math.min(SPOTLIGHT_MS, end - Date.now()), index(limit.spotlight)).catch((e: unknown) => {
      // It was still looking at what Spotlight named: there may be more.
      if (paths.size && e instanceof NoAnswer) partial = true;
      return false;
    });
  }
  if (!paths.size) await within(end - Date.now(), walkAll(asked.map(walk))).catch(() => (partial = true));
  const tops = (await Promise.all(asked)).filter((top) => top !== undefined);
  const place = (at: string) => tops.indexOf(topFor(at, tops)!);
  const inOrder = [...paths].sort(([a], [b]) => place(a) - place(b)).map(([, as]) => as);
  const unsure = !('size' in what) && inOrder.length > 0 && !sure;
  return { paths: inOrder, partial, unread: [...unread], silent: [...silent], ...(unsure && { unsure }) };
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
  what: Dropped,
  roots: readonly DropRoot[],
  home: string,
  { execArgv = [], againMs = AGAIN_MS }: { execArgv?: string[]; againMs?: number } = {},
): Promise<DropSearch & { home: string }> {
  const search = async () => {
    const skip = [...held];
    const { answer, gone } = askApart<DropSearch & { home: string }>(
      import.meta.url,
      CHILD_FLAG,
      { what, roots, home, skip },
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

/** What the page hears of what was dropped: where it lies, each place quoted for `shell`. `own` is the home folder. */
export async function answerDropped(
  what: Dropped,
  roots: readonly DropRoot[],
  own: string,
  shell: string,
): Promise<DropAnswer> {
  const { paths, partial, unread, silent, unsure, home } = await searchDropped(what, roots, own).catch(() => {
    throw new TerminalRefused(503, 'NERV could not look for what you dropped. Drop it again.');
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
    ...(unsure && { unsure }),
  };
}

/** F-174-T26: the whole path of a file on another computer, or undefined. It is only quoted: nothing is looked for. */
export function readRemotePath(input: Record<string, unknown>): string | undefined {
  const { path } = input;
  if (Object.keys(input).join() !== 'path' || typeof path !== 'string') return undefined;
  return path.startsWith('/') && path.length <= 5000 ? path : undefined;
}

const isName = (name: unknown): name is string =>
  typeof name === 'string' && /^[^/\0]{1,255}$/.test(name) && name !== '.' && name !== '..';

/** What the page sent, or undefined. */
export function readDropped(input: Record<string, unknown>): Dropped | undefined {
  const { name, size, modified, children, whole } = input;
  const keys = Object.keys(input).sort().join();
  if (!isName(name)) return undefined;
  if (keys === 'children,name,whole') {
    if (!Array.isArray(children) || children.length > MAX_CHILDREN || !children.every(isName)) return undefined;
    return typeof whole === 'boolean' ? { name, children, whole } : undefined;
  }
  if (keys !== 'modified,name,size') return undefined;
  if (!Number.isSafeInteger(size) || (size as number) < 0 || !Number.isSafeInteger(modified)) return undefined;
  return { name, size: size as number, modified: modified as number };
}

answerApart<{ what: Dropped; roots: DropRoot[]; home: string; skip: string[] }>(
  CHILD_FLAG,
  async ({ what, roots, home, skip }) => {
    const [at, found] = await Promise.all([
      within(FOLDER_MS, realpath(home)).catch(() => home),
      findDropped(what, roots, { skip, ...(process.platform === 'darwin' && { spotlight: askSpotlight }) }),
    ]);
    return { ...found, home: at };
  },
);
