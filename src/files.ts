/**
 * F-174-T13: the folders and files the Coding page shows and, in a worktree, saves (F-174-T15). What may be shown is decided here, on the real path
 * with every link resolved, never on the page:
 * - in a repository or a worktree everything but what git and tools keep keys in (`keepsSignIns`);
 * - elsewhere under the owner's home nothing hidden (a name with a dot in front: keys, NERV's data, the sign-ins of
 *   agents and tools) and nothing in a `Library`, where macOS keeps browser profiles and keys;
 * - nothing outside home and the repositories, and never NERV's data or its install folder, wherever they are;
 * - in no place a file whose name says that it holds keys or passwords (`holdsKeys`).
 * What is closed is left out of its folder, and asking for it is refused.
 */
import { createHash } from 'node:crypto';
import { constants, type Dir, type Dirent, type Stats } from 'node:fs';
import { open, opendir, readdir, readlink, realpath, rename, stat, unlink, type FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { answerApart, askApart, NoAnswer, within } from './apart.ts';
import { MAX_TEXT, redactFile } from './coding-job-output.ts';
import type { FileListing, FileLocked, FilePlace, FileRead, FileSave, FileShown } from './files-view.ts';
import { recorded, type Recorder } from './joined-record.ts';
import { isRemote, type RemoteFiles } from './remote-files.ts';

export interface FileRoots {
  home: string;
  /** Repositories and worktrees, named as in the terminals' list. */
  projects: readonly { id: string; label: string; path: string; readOnly?: true }[];
  /** NERV's own data and install folders. */
  denied: readonly string[];
}

/** What the page asks for: a place of the tree's top, and the way from there. */
interface Asked {
  place: string;
  path: string;
}

const MAX_LISTED = 1000;
const READ_MS = 1500;
/** One link to a dead disk does not hold back the folder it lies in. */
const LINK_MS = 500;
const CHILD_FLAG = '--nerv-files';
/** macOS: an open fails when any part of the path is a link (sys/fcntl.h; Node names no constant for it). */
const O_NOFOLLOW_ANY = 0x20000000;
const WHY = {
  'not-shown': [403, 'NERV does not show this.'],
  off: [403, 'Files open only from the dashboard or a paired phone, while terminals are on.'],
  unread: [503, 'This could not be read.'],
  silent: [504, 'This does not answer.'],
  gone: [404, 'It is not there.'],
  'read-only': [403, 'This is shown, not edited.'],
  hidden: [403, 'This file has secrets hidden, so it is not edited here.'],
  changed: [409, 'The file changed on disk since it was opened.'],
  packages: [403, 'This is an installed package, so it is not edited here.'],
  protected: [403, 'This file is protected or has a second name, so it is not edited here.'],
  'line-ends': [403, 'This file has more than one kind of line end, so it is not edited here.'],
  'not-text': [400, 'This text holds a character that no text file can keep.'],
  'too-big': [413, 'This is too long to save here.'],
  saving: [409, 'Another save of this file has not ended yet.'],
  unsaved: [503, 'This could not be saved; the file is as it was.'],
  // F-174-T26, on another computer. Not 502 or 504: the page takes those for NERV itself being away.
  'link': [409, 'This is a link: NERV follows none on another computer.'],
  'listing': [409, 'A name in this folder there is not plain, so NERV opens no file in it.'],
  'host-key': [503, 'The key of that computer is not trusted: open a terminal on it to see how to check it.'],
  'host-sign-in': [503, 'That computer did not take your sign-in.'],
  'host-unread': [503, 'That computer does not let this be read.'],
  'host-silent': [503, 'That computer does not answer.'],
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
const refusal = (e: unknown): FilesRefused => {
  if (e instanceof FilesRefused) return e;
  if (e instanceof NoAnswer) return new FilesRefused('silent');
  const closed = ['EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  return new FilesRefused(closed ? 'unread' : 'gone');
};

/** The disks here do not tell capitals apart, so no comparison does. */
export const inside = (path: string, folder: string): boolean =>
  (path + sep).toLowerCase().startsWith((folder + sep).toLowerCase());
const names = (path: string, folder: string): string[] =>
  relative(folder.toLowerCase(), path.toLowerCase()).split(sep).filter(Boolean);
const closed = (parts: string[]): boolean => parts.some((n) => n.startsWith('.') || n === 'library');

const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|swift|c|cc|cpp|h|hpp|cs|php|scala|dart|vue|svelte|html|s?css)$/;
/** Files and folders that git and tools keep sign-ins and keys in, a copy or a variant of one too (.npmrc-ci). */
const SIGN_INS = [
  /^\.(?:npmrc|netrc|git-credentials|pypirc|pgpass|htpasswd|vault-token|dockercfg|my\.cnf)(?:[^a-z0-9].*)?$/,
  /^\.(?:aws|ssh|gnupg|kube)(?:[.~ ].*)?$/,
  /^\.env|\.tfstate|\.git$/,
];
/** `parts` as `names` gives them, in small letters. */
const keepsSignIns = (parts: string[]): boolean =>
  parts.some(
    (n, i) =>
      SIGN_INS.some((name) => name.test(n)) ||
      (/\.env(?:[^a-z0-9].*)?$/.test(n) && !CODE.test(n)) ||
      (n.startsWith('config.json') && parts[i - 1] === '.docker'),
  );
/** What a copy of a file has after its name. */
const COPY = /(?:~|[. ](?:bak|backup|old|orig|save|copy|\d+))+$/;
/** A key, a store of passwords or a list of them by its name. Code may be called so: that opens. */
function holdsKeys(path: string): boolean {
  const name = basename(path).toLowerCase().replace(COPY, '');
  if (CODE.test(name)) return false;
  return (
    (/^id_(?:(?:rsa|dsa|ecdsa|ed25519).*|[^.]*)$/.test(name) && !name.endsWith('.pub')) ||
    /\.(?:pem|key|p12|pfx|ppk|kdbx|jwk)$|^credentials/.test(name) ||
    /(?:password|bitwarden|lastpass|accesskeys|^logins).*\.(?:csv|json)$/.test(name)
  );
}

/** Whether the name of a file of a project (`path` from its folder) keeps it closed here: a comparison refuses it too. */
export const closedByName = (path: string): boolean =>
  keepsSignIns(path.toLowerCase().split('/').filter(Boolean)) || holdsKeys(path);

interface Known {
  home: string;
  projects: string[];
  denied: string[];
}

/** The folders as they really are; another project counts as it is written, since opening it is not what was asked. */
async function known(roots: FileRoots, place: string): Promise<Known> {
  const real = (path: string) =>
    realpath(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return path;
      throw e;
    });
  const [home, projects, denied] = await Promise.all([
    real(roots.home),
    Promise.all(roots.projects.map((p) => (`project:${p.id}` === place ? real(p.path) : p.path))),
    Promise.all(roots.denied.map(real)),
  ]);
  return {
    home,
    // One in a hidden folder, or above home, would open what is closed there.
    projects: projects.filter((p) => !inside(home, p) && !(inside(p, home) && closed(names(p, home)))),
    denied: [...roots.denied, ...denied],
  };
}

/** The repository or worktree a path is in, the innermost one. */
const projectOf = (path: string, k: Known): string | undefined =>
  k.projects.filter((p) => inside(path, p)).sort((a, b) => b.length - a.length)[0];

function shown(path: string, k: Known): boolean {
  if (k.denied.some((d) => inside(path, d))) return false;
  const project = projectOf(path, k);
  if (!project && !inside(path, k.home)) return false;
  const parts = names(path, project ?? k.home);
  return !keepsSignIns(parts) && (!!project || !closed(parts));
}

/** The top of the tree. Nothing is read here: a look at Desktop alone can make macOS ask the owner. */
export const filePlaces = (roots: FileRoots): FilePlace[] => [
  ...roots.projects.map(({ id, label }) => ({ id: `project:${id}`, label, group: 'projects' as const })),
  { id: 'desktop', label: 'Desktop' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'documents', label: 'Documents' },
  { id: 'home', label: '~' },
];

function placePath(roots: FileRoots, place: string): string {
  if (place === 'desktop') return join(roots.home, 'Desktop');
  if (place === 'downloads') return join(roots.home, 'Downloads');
  if (place === 'documents') return join(roots.home, 'Documents');
  if (place === 'home') return roots.home;
  const project = roots.projects.find((p) => `project:${p.id}` === place);
  if (!project) throw new FilesRefused('gone');
  return project.path;
}

/** The real path of what the page asks for, when it may be shown. */
async function resolved(
  roots: FileRoots,
  { place, path }: Asked,
  what: 'folder' | 'file',
): Promise<{ path: string; k: Known }> {
  const k = await known(roots, place);
  const may = (p: string) => shown(p, k) && !(what === 'file' && holdsKeys(p));
  const at = join(await realpath(placePath(roots, place)), path);
  // Before it is looked for: whether something closed is there is not told either.
  if (!may(at)) throw new FilesRefused('not-shown');
  const found = await realpath(at);
  if (!may(found)) throw new FilesRefused('not-shown');
  return { path: found, k };
}

/** F-174-T66: the real path of a folder the tree may show, for a terminal to open in. */
export async function locate(roots: FileRoots, asked: Asked): Promise<string> {
  const { path } = await resolved(roots, asked, 'folder');
  if (!(await stat(path)).isDirectory()) throw new FilesRefused('gone');
  return path;
}

/** Names as a person counts them. */
export const byName = new Intl.Collator('en', { numeric: true }).compare;

/** One folder's entries, folders first. What is not shown is left out. */
export async function listFolder(roots: FileRoots, asked: Asked): Promise<FileListing> {
  const { path, k } = await resolved(roots, asked, 'folder');
  const found: Dirent[] = [];
  let more = false;
  for await (const e of await openFolder(path)) {
    if (!shown(join(path, e.name), k)) continue;
    if ((more = found.length === MAX_LISTED)) break;
    found.push(e);
  }
  // Where a folder can only be listed by its path, one swapped for a link meanwhile would have listed another.
  if ((await realpath(path)) !== path) throw new FilesRefused('gone');
  // A link shows as what it leads to, when that may be shown itself.
  const target = async (e: Dirent): Promise<Dirent | Stats | undefined> => {
    if (!e.isSymbolicLink()) return e;
    const to = await realpath(join(path, e.name));
    if (!shown(to, k)) return undefined;
    const info = await stat(to);
    return info.isFile() && holdsKeys(to) ? undefined : info;
  };
  const kinds = await Promise.all(found.map((e) => within(LINK_MS, target(e)).catch(() => undefined)));
  const entries = found.flatMap(({ name }, i) => {
    const kind = kinds[i]?.isDirectory() ? ('folder' as const) : kinds[i]?.isFile() ? ('file' as const) : undefined;
    return kind && !(kind === 'file' && holdsKeys(name)) ? [{ name, kind }] : [];
  });
  entries.sort((a, b) => (a.kind === b.kind ? byName(a.name, b.name) : a.kind === 'folder' ? -1 : 1));
  return { entries, more };
}

/** The first bytes of every SQLite file. */
export const SQLITE_HEAD = 'SQLite format 3\0';

/**
 * F-174-T18: the real path of a file of a place that may be shown, reached through no link, for a reader that opens it
 * itself.
 */
export const shownFile = async (roots: FileRoots, input: { place: string; path: string }): Promise<string> => {
  const top = await resolved(roots, { place: input.place, path: '' }, 'folder');
  const { path, k } = await resolved(roots, asked(input), 'file');
  if (path !== join(top.path, input.path) || otherName(await stat(path), path, k)) throw new FilesRefused('not-shown');
  return path;
};

const MAX_FOUND = 100;
const MAX_FOLDERS = 5000;
/** F-174-T18: the files of a project that are `wanted`, nearest first; no link is followed and no installed package read. */
export async function filesOfProject(
  roots: FileRoots,
  place: string,
  wanted: (path: string) => boolean,
  { folders: most = MAX_FOLDERS, until = Infinity }: { folders?: number; until?: number } = {},
): Promise<{ files: string[]; more: boolean }> {
  const { path: top, k: all } = await resolved(roots, { place, path: '' }, 'folder');
  // No other project has a say here, and with hundreds of them asking each takes most of the time.
  const k = { ...all, projects: all.projects.filter((p) => inside(p, top) || inside(top, p)) };
  const files: string[] = [];
  const folders = [''];
  for (let i = 0; i < folders.length; i++) {
    if (i === most || Date.now() >= until || files.length >= MAX_FOUND)
      return { files: files.slice(0, MAX_FOUND), more: true };
    // One that cannot be read, or has gone meanwhile, has nothing to show.
    const entries = await readdir(join(top, folders[i]!), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const path = folders[i] ? `${folders[i]}/${e.name}` : e.name;
      if (e.name.startsWith('.') || e.name === 'node_modules' || (e.isFile() && !wanted(path))) continue;
      if (!shown(join(top, path), k)) continue;
      if (e.isDirectory()) folders.push(path);
      else if (e.isFile() && !holdsKeys(path)) files.push(path);
    }
  }
  return { files, more: false };
}

/** The same file may have a name in a closed folder too; in a repository package managers link files so. */
const otherName = (info: Stats, path: string, k: Known): boolean =>
  info.isFile() && info.nlink > 1 && !projectOf(path, k);

/** Opens a real path with no link followed anywhere in it, and never waits on a pipe. */
async function openReal(path: string, flags: number = constants.O_RDONLY, mode?: number): Promise<FileHandle> {
  const noLinks = process.platform === 'darwin' ? O_NOFOLLOW_ANY : (constants.O_NOFOLLOW ?? 0);
  const file = await open(path, flags | (constants.O_NONBLOCK ?? 0) | noLinks, mode);
  if (process.platform !== 'linux' || (await readlink(`/proc/self/fd/${file.fd}`)) === path) return file;
  await file.close();
  throw new FilesRefused('gone');
}

/**
 * Opens a folder to list it by its number, not by its path: whatever is put in its place meanwhile, even for a moment,
 * is not what gets listed. A disk that knows no such numbers is listed by the path, which is checked again afterwards.
 */
async function openFolder(path: string): Promise<Dir> {
  if (process.platform === 'win32') return opendir(path);
  const folder = await openReal(path);
  try {
    const { dev, ino } = await folder.stat({ bigint: true });
    const byNumber = process.platform === 'linux' ? `/proc/self/fd/${folder.fd}` : `/.vol/${dev}/${ino}`;
    return await opendir(byNumber).catch(() => opendir(path));
  } finally {
    await folder.close();
  }
}

/** An open file's facts and its first MAX_TEXT bytes. */
async function contents(file: FileHandle): Promise<{ info: Stats; bytes: Buffer }> {
  const info = await file.stat();
  const size = info.isFile() ? Math.min(info.size, MAX_TEXT) : 0;
  const bytes = Buffer.alloc(size);
  let read = 0;
  for (let n = -1; n !== 0 && read < size; read += n) n = (await file.read(bytes, read, size - read, read)).bytesRead;
  return { info, bytes: bytes.subarray(0, read) };
}

/** A file's text with its secrets hidden, or why there is none. */
export async function readShownFile(roots: FileRoots, asked: Asked): Promise<FileRead> {
  const { path, k } = await resolved(roots, asked, 'file');
  const name = basename(path);
  if (!(await stat(path)).isFile()) return { name, missing: 'binary' };
  const file = await openReal(path);
  try {
    const { info, bytes } = await contents(file);
    if (!info.isFile()) return { name, missing: 'binary' };
    if (otherName(info, path, k)) throw new FilesRefused('not-shown');
    const { size } = info;
    const head = await file.read(Buffer.alloc(SQLITE_HEAD.length), 0, SQLITE_HEAD.length, 0);
    if (head.buffer.toString('latin1') === SQLITE_HEAD) return { name, missing: 'database', size };
    if (size > MAX_TEXT) return { name, missing: 'large', size };
    const text = readable(bytes);
    if (text === undefined) return { name, missing: 'binary', size };
    if (!asked.place.startsWith('project:')) return { name, ...redactFile(text) };
    const project = await ownerOf(roots, path);
    return { name, ...asEdited(path, project, bytes, text, lockOf(path, project, info, text)) };
  } finally {
    await file.close();
  }
}

/**
 * F-174-T15: the innermost project a path is in, whichever place it was asked from. Each counts as it is written and as
 * it really is, one in a hidden folder too: here one too many only closes a file.
 */
async function ownerOf(roots: FileRoots, path: string): Promise<{ path: string; readOnly: boolean }> {
  const all = await Promise.all(
    roots.projects.map(async (p) => {
      const real = await within(LINK_MS, realpath(p.path)).catch(() => p.path);
      return [p.path, real].map((x) => ({ path: x, readOnly: !!p.readOnly }));
    }),
  );
  const around = all.flat().filter((p) => inside(path, p.path));
  const top = Math.max(...around.map((p) => p.path.length));
  const inner = around.filter((p) => p.path.length === top);
  return { path: inner[0]?.path ?? path, readOnly: inner.some((p) => p.readOnly) };
}

/** Why a file of a project is not edited here. */
function lockOf(
  path: string,
  project: { path: string; readOnly: boolean },
  info: Stats,
  text: string,
): FileLocked | undefined {
  if (project.readOnly) return 'read-only';
  // The next install writes over them, and other projects may share them.
  if (names(path, project.path).includes('node_modules')) return 'packages';
  // A second name would keep the old text, since a save puts a new file in place of this one.
  if (info.nlink > 1 || !(info.mode & 0o200)) return 'protected';
  // The editor knows one kind of line end for a file, and would change the others.
  if (/\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?<!\r)\n/.test(text))) return 'line-ends';
  return undefined;
}

const versionOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
/** Hooks, an agent's settings and workflows: what stands in them runs by itself. */
const STEERS_TOOLS = /(?:^|\/)(?:\.husky|\.claude|\.github\/workflows)\//;

function asEdited(
  path: string,
  project: { path: string },
  bytes: Buffer,
  text: string,
  locked: FileLocked | undefined,
): FileShown {
  const shown = redactFile(text);
  return {
    ...shown,
    ...(locked ? { locked } : !shown.hidden && { version: versionOf(bytes) }),
    ...(STEERS_TOOLS.test(names(path, project.path).join('/')) && { tools: true as const }),
  };
}

const MARK = Buffer.from([0xef, 0xbb, 0xbf]);
/** A save ends or is killed long before this (READ_MS and the start of its process): what is left of it is in no use. */
const LEFT_OVER_MS = 10_000;

/**
 * F-174-T15: saves the text of a file of a worktree. `version` names the bytes the page read: a file that differs now is
 * not written over, and one with secrets hidden is not edited, since the page does not hold what the file holds. The new
 * text goes into a file beside it, which then takes its name: killed at any moment, the old text or the new one is there.
 */
export async function writeShownFile(roots: FileRoots, asked: Asked, text: string, version: string): Promise<FileRead> {
  if (!asked.place.startsWith('project:')) throw new FilesRefused('read-only');
  // UTF-8 has no half of a pair, and a NUL would make it no text.
  if (/[\0\p{Surrogate}]/u.test(text)) throw new FilesRefused('not-text');
  const path = await shownFile(roots, asked);
  const project = await ownerOf(roots, path);
  const now = async () => {
    const file = await openReal(path);
    try {
      return await contents(file);
    } finally {
      await file.close();
    }
  };
  const { info, bytes } = await now();
  if (info.size > MAX_TEXT) throw new FilesRefused('too-big');
  const current = info.isFile() ? readable(bytes) : undefined;
  if (current === undefined) throw new FilesRefused('read-only');
  const locked = lockOf(path, project, info, current);
  if (locked) throw new FilesRefused(locked);
  if (redactFile(current).hidden) throw new FilesRefused('hidden');
  if (versionOf(bytes) !== version) throw new FilesRefused('changed');
  // The page is given the text without its byte order mark.
  const out = Buffer.concat([bytes.subarray(0, 3).equals(MARK) ? MARK : Buffer.alloc(0), Buffer.from(text)]);
  if (out.length > MAX_TEXT) throw new FilesRefused('too-big');

  // One name for each file, so two saves of it never cross.
  const beside = join(dirname(path), `.nerv-save-${versionOf(Buffer.from(basename(path))).slice(0, 16)}`);
  const left = await stat(beside).catch(() => undefined);
  if (left && Date.now() - left.mtimeMs > LEFT_OVER_MS) await unlink(beside).catch(() => {});
  const file = await openReal(beside, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600).catch((e) => {
    throw unsaved(e);
  });
  try {
    try {
      await file.chmod(info.mode & 0o7777);
      await file.writeFile(out);
      await file.sync();
    } finally {
      await file.close();
    }
    const again = await now();
    if (again.info.ino !== info.ino || versionOf(again.bytes) !== version) throw new FilesRefused('changed');
    await rename(beside, path);
  } catch (e) {
    await unlink(beside).catch(() => {});
    throw unsaved(e);
  }
  return { name: basename(path), ...asEdited(path, project, out, text, undefined) };
}
const unsaved = (e: unknown): FilesRefused => {
  if (e instanceof FilesRefused) return e;
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (code === 'EEXIST') return new FilesRefused('saving');
  return new FilesRefused(['EPERM', 'EACCES', 'EROFS'].includes(code) ? 'protected' : 'unsaved');
};

/** The text of a file; undefined when it is none. */
export function readable(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function asked({ place, path }: Record<string, unknown>): Asked {
  if (typeof place !== 'string') throw new FilesRefused('gone');
  if (typeof path !== 'string' || path.length > 4096 || path.includes('\0') || isAbsolute(path))
    throw new FilesRefused('not-shown');
  if (path.split(/[\\/]/).includes('..')) throw new FilesRefused('not-shown');
  return { place, path };
}

/** What waits for an answer, and what did not answer a moment ago: neither is asked twice. */
const waiting = new Map<string, Promise<unknown>>();
/** How many are asked at the same moment; one that did not answer no longer counts. */
const MAX_BUSY = 8;
let busy = 0;
const AGAIN_MS = 5000;

/** `folder` asks only where it is (`locate`). */
type Look = 'list' | 'read' | 'folder' | 'write';

/** Lists or reads in a process of its own (src/apart.ts), so a folder that never answers holds nothing here. */
export async function filesApart(
  what: Look,
  roots: FileRoots,
  input: Record<string, unknown>,
  { execArgv = [], againMs = AGAIN_MS }: { execArgv?: string[]; againMs?: number } = {},
): Promise<unknown> {
  if (what === 'write' && (typeof input.text !== 'string' || typeof input.version !== 'string'))
    throw new FilesRefused('not-shown');
  const request = {
    what,
    roots,
    asked: asked(input),
    ...(what === 'write' && { text: input.text as string, version: input.version as string }),
  };
  // Refused before a process starts.
  placePath(roots, request.asked.place);
  const key = JSON.stringify(request);
  const running = waiting.get(key);
  if (running) return running;
  if (busy >= MAX_BUSY) throw new FilesRefused('silent');
  const { answer, gone } = askApart<{ done: unknown } | { refused: FilesRefused['code'] }>(
    import.meta.url,
    CHILD_FLAG,
    request,
    { ms: READ_MS, threads: 32, execArgv },
  );
  busy++;
  let silent = false;
  const result = answer.then(
    (a) => {
      if ('refused' in a) {
        silent = a.refused === 'silent';
        throw new FilesRefused(a.refused);
      }
      return a.done;
    },
    () => {
      silent = true;
      throw new FilesRefused('silent');
    },
  );
  waiting.set(key, result);
  const forget = () => waiting.delete(key);
  const over = () => {
    busy--;
    if (silent) void gone.then(() => setTimeout(forget, againMs).unref());
    else forget();
  };
  result.then(over, over);
  return result;
}

/** The longest text, where JSON takes six bytes for one, and where it goes. */
const WRITE_LIMIT = 6 * MAX_TEXT + 32_768;

/**
 * `/api/files`: the places; `/list`, `/read` and `/write` take theirs in the body, since addresses of refused requests are
 * kept. `who` is asked again once the request has fully arrived: the sign-in or the terminals may have ended meanwhile.
 */
export async function handleFilesRoute(
  roots: FileRoots,
  req: IncomingMessage,
  path: string,
  who: () => { device: string } | undefined,
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
  remote?: RemoteFiles,
  saves?: Recorder<FileSave>,
): Promise<void> {
  const input = async (limit?: number) => {
    const value = await readBody(req, limit);
    if (!who()) throw new FilesRefused('off');
    return value;
  };
  const look = async (what: 'list' | 'read') => {
    const value = await input();
    return remote && isRemote(value.place) ? remote.look(what, value) : filesApart(what, roots, value);
  };
  try {
    if (!who()) throw new FilesRefused('off');
    if (path === '/api/files' && req.method === 'GET')
      reply(200, { places: [...filePlaces(roots), ...(remote?.places() ?? [])] });
    else if (path === '/api/files/list' && req.method === 'POST') reply(200, await look('list'));
    else if (path === '/api/files/read' && req.method === 'POST') reply(200, await look('read'));
    else if (path === '/api/files/write' && req.method === 'POST' && saves) {
      const value = await input(WRITE_LIMIT);
      const device = who()!.device;
      const label = roots.projects.find((p) => `project:${p.id}` === value.place)?.label.slice(0, 200) ?? 'NERV';
      const note = (ok: boolean) =>
        recorded(saves, { label, path: String(value.path), size: Buffer.byteLength(String(value.text)), device, ok })
          // The file is saved either way, and the page must hear that.
          .catch((e: Error) => console.error(`A saved file is not in the ledger: ${e.message}`));
      try {
        const saved = await filesApart('write', roots, value);
        await note(true);
        reply(200, saved);
      } catch (e) {
        if (e instanceof FilesRefused && e.code === 'silent') await note(false);
        throw e;
      }
    } else reply(404, { error: 'Unknown operation.' });
  } catch (e) {
    if (!(e instanceof FilesRefused)) throw e;
    reply(e.status, { error: e.message, code: e.code });
  }
}

const look = (what: Look, roots: FileRoots, asked: Asked, text = '', version = ''): Promise<object | string> => {
  if (what === 'list') return listFolder(roots, asked);
  if (what === 'write') return writeShownFile(roots, asked, text, version);
  return what === 'read' ? readShownFile(roots, asked) : locate(roots, asked);
};

answerApart<{ what: Look; roots: FileRoots; asked: Asked; text?: string; version?: string }>(
  CHILD_FLAG,
  async ({ what, roots, asked, text, version }) => {
    try {
      return { done: await within(READ_MS, look(what, roots, asked, text, version)) };
    } catch (e) {
      return { refused: refusal(e).code };
    }
  },
);
