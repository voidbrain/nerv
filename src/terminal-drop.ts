/**
 * F-174-T04: a file dropped from the Mac on a terminal (docs/decisions/web-terminals.md, section 5). The browser tells
 * only its name, size and date, so the base looks for it where NERV may look, and answers its path quoted for the shell.
 * A file's name is another person's text: one that could act at a prompt is refused, never cleaned.
 */
import { fork } from 'node:child_process';
import type { Dir } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killChild } from './kill-child.ts';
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
  /** Searched after the others. */
  later?: true;
}

/** More than this is no choice for a person. */
const MAX_FOUND = 8;
const MAX_ENTRIES = 100_000;
const MAX_MS = 3000;
const FOLDER_MS = 1000;
/** How long the search's process may take to start, on a busy machine. */
const START_MS = 3000;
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

/** The terminal's own folder, the listed repositories, Desktop and Downloads; of the home folder only the files in it. */
export function dropRoots(folders: readonly TerminalFolder[], own: { path: string }): DropRoot[] {
  const home = folders.find((f) => f.id === 'home')?.path;
  return [
    { path: own.path, ...(own.path === home && { flat: true as const }) },
    ...(home ? ['Desktop', 'Downloads'].map((name) => ({ path: join(home, name) })) : []),
    ...folders
      .filter((f) => f.readOnly && !f.id.startsWith('install/'))
      .map(({ path }) => ({ path, later: true as const })),
  ];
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

class NoAnswer extends Error {}
/** Waits at most this long: macOS holds a read while it asks the owner, a sleeping network disk for minutes. */
async function within<T>(ms: number, read: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new NoAnswer()), ms);
  });
  return Promise.race([read, gaveUp]).finally(() => clearTimeout(timer));
}

/**
 * Looks near each top first, follows no link and enters no closed folder. The folders are searched side by side, so one
 * that does not answer takes no time from the others; the repositories after the terminal's folder, Desktop and
 * Downloads. A read that is held holds a thread, so the service runs this in a process of its own (`searchDropped`).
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
  const paths = new Set<string>();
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
            // The browser cuts the date to a whole millisecond.
            if (is?.size !== file.size || Math.abs(is.mtimeMs - file.modified) >= 2) continue;
            if (paths.size === MAX_FOUND) partial = true;
            else paths.add(at);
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
    for (const group of [roots.filter((r) => !r.later), roots.filter((r) => r.later)]) {
      const looked = Promise.all(group.map(look));
      await within(end - Date.now(), looked).catch(() => (partial = true));
      if (partial) break;
    }
  return { paths: [...paths], partial, unread: [...unread], silent: [...silent] };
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
  const search = () =>
    new Promise<DropSearch & { home: string }>((done, fail) => {
      const skip = [...held];
      const child = fork(fileURLToPath(import.meta.url), [CHILD_FLAG], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          // Every folder may hold one for each second of the search, and home one more.
          UV_THREADPOOL_SIZE: String(Math.min(1024, (roots.length + 1) * 4)),
        },
      });
      const late = setTimeout(() => stop(new Error('The search did not answer.')), MAX_MS + START_MS);
      const stop = (e: Error) => {
        clearTimeout(late);
        killChild(child, 'SIGKILL');
        fail(e);
      };
      child.once('message', (message) => {
        const result = message as DropSearch & { home: string };
        const asked = result.silent.filter((path) => !skip.includes(path));
        for (const path of asked) held.add(path);
        const forget = () => asked.forEach((path) => held.delete(path));
        child.once('exit', () => setTimeout(forget, againMs).unref());
        done(result);
        stop(new Error('Ended.'));
      });
      child.once('error', stop);
      child.once('exit', () => stop(new Error('The search ended early.')));
      child.send({ file, roots, home, skip }, () => {});
    });
  const mine = turn.then(search);
  turn = mine.catch(() => {});
  return mine;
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

if (process.argv[2] === CHILD_FLAG) {
  // An ordinary exit would wait for a read that is held.
  process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
  process.once('message', async (message) => {
    const { file, roots, home, skip } = message as {
      file: DroppedFile;
      roots: DropRoot[];
      home: string;
      skip: string[];
    };
    const [at, found] = await Promise.all([
      within(FOLDER_MS, realpath(home)).catch(() => home),
      findDropped(file, roots, { skip }),
    ]);
    process.send!({ ...found, home: at });
  });
}
