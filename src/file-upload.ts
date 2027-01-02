/**
 * F-174-T67: uploads a file from the owner's Mac into a folder of the Files window. Checks the target folder on its
 * real path with the same refusals as a save (src/files.ts), never replaces an existing name without a confirmed
 * version, never replaces a folder or a link, and moves a temporary file into place atomically. A new file is never
 * executable; one that replaces another keeps who may read and run it, as a save does.
 */
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, realpath, rename, unlink, type FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { answerApart, askApart, NoAnswer, within } from './apart.ts';
import { holdsKeys, inside, names } from './file-names.ts';
import {
  asked,
  filePlaces,
  FilesRefused,
  INSTALL_PLACE,
  locate,
  openReal,
  ownerOf,
  placePath,
  resolved,
  shown,
  toolsRun,
  type FileRoots,
} from './files.ts';
import { MAX_UPLOAD_BYTES, type FileInPlace, type FileSave, type FileUploaded } from './files-view.ts';
import { recorded, type Recorder } from './joined-record.ts';
import { isRemote } from './remote-files.ts';

/** Base64 expands 3 bytes to 4, plus the JSON envelope around place, path, name and version. */
export const MAX_UPLOAD_BODY = Math.ceil((MAX_UPLOAD_BYTES * 4) / 3) + 32_768;
const MAX_NAME_BYTES = 255;
const UPLOAD_MS = 5000;
const CHILD_FLAG = '--nerv-upload';
/** Also what turns the reading direction: it would show a name as another one. */
const CONTROL = /[\p{Cc}\p{Bidi_Control}]/u;
/** What base64 has none of. A pattern for the whole text overflows the stack at 5 MB, so its end is looked at apart. */
const NOT_BASE64 = /[^A-Za-z0-9+/]/;
/** An upload ends or is killed before this: what is left of it is in no use. */
const LEFT_OVER_MS = 10_000;

const UPLOAD_WHY = {
  exists: [409, 'A file with this name already exists.'],
  'bad-name': [400, 'This file name is not a plain name.'],
  'bad-data': [400, 'The uploaded file could not be read.'],
  'is-folder': [409, 'A folder with this name already exists.'],
} as const;

export class UploadRefused extends Error {
  readonly status: number;
  readonly code: keyof typeof UPLOAD_WHY;
  readonly version: string | undefined;
  readonly about: FileInPlace | undefined;
  constructor(code: keyof typeof UPLOAD_WHY, version?: string, about?: FileInPlace) {
    super(UPLOAD_WHY[code][1]);
    this.status = UPLOAD_WHY[code][0];
    this.code = code;
    this.version = version;
    this.about = about;
  }
}

export interface UploadInput {
  place: string;
  path: string;
  name: string;
  bytes: Buffer;
  version?: string;
}

function plainName(name: unknown): string {
  if (
    typeof name !== 'string' ||
    !name ||
    name === '.' ||
    name === '..' ||
    /[/\\]/.test(name) ||
    CONTROL.test(name) ||
    Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES
  )
    throw new UploadRefused('bad-name');
  return name;
}

/** A name as a disk may read it: no difference between capitals (the long s and the Kelvin sign too), no-width letters. */
const asDisk = (name: string): string =>
  name
    .normalize('NFC')
    .replace(/\p{Cf}/gu, '')
    .toUpperCase()
    .toLowerCase();

function decodeBytes(data: unknown): Buffer {
  if (typeof data !== 'string') throw new UploadRefused('bad-data');
  const maxEncoded = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4;
  if (data.length > maxEncoded) throw new FilesRefused('too-big');
  if (data.length % 4 || NOT_BASE64.test(data.replace(/={1,2}$/, ''))) throw new UploadRefused('bad-data');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_UPLOAD_BYTES) throw new FilesRefused('too-big');
  return bytes;
}

async function hashHandle(file: FileHandle): Promise<string> {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(65_536);
  for (let at = 0; ;) {
    const { bytesRead } = await file.read(chunk, 0, chunk.length, at);
    if (bytesRead === 0) break;
    hash.update(chunk.subarray(0, bytesRead));
    at += bytesRead;
  }
  return hash.digest('hex');
}

function mapError(e: unknown, writing: boolean): FilesRefused | UploadRefused {
  if (e instanceof FilesRefused || e instanceof UploadRefused) return e;
  if (e instanceof NoAnswer) return new FilesRefused('silent');
  const code = (e as NodeJS.ErrnoException).code ?? '';
  if (code === 'ELOOP') return new FilesRefused('not-shown');
  if (code === 'EISDIR') return new UploadRefused('is-folder');
  if (writing) {
    if (code === 'EEXIST') return new FilesRefused('saving');
    return new FilesRefused(['EPERM', 'EACCES', 'EROFS'].includes(code) ? 'protected' : 'unsaved');
  }
  return new FilesRefused(['EPERM', 'EACCES'].includes(code) ? 'unread' : 'gone');
}

/** Reads an existing target without following any link; returns null when absent. */
async function inspectExisting(target: string): Promise<{ info: Stats; version: string } | null> {
  let st: Stats;
  try {
    st = await lstat(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw mapError(e, false);
  }
  if (st.isSymbolicLink()) throw new FilesRefused('not-shown');
  if (st.isDirectory()) throw new UploadRefused('is-folder');
  if (!st.isFile()) throw new FilesRefused('protected');
  const file = await openReal(target).catch((e) => {
    throw mapError(e, false);
  });
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new FilesRefused('protected');
    if (info.nlink > 1 || !(info.mode & 0o200)) throw new FilesRefused('protected');
    return { info, version: await hashHandle(file) };
  } finally {
    await file.close();
  }
}

/** Writes a new file (or replaces one whose version matches) inside a verified local folder. */
export async function uploadFile(roots: FileRoots, input: UploadInput): Promise<FileUploaded> {
  if (isRemote(input.place) || input.place === INSTALL_PLACE) throw new FilesRefused('read-only');
  const folderAsked = asked({ place: input.place, path: input.path });
  const name = plainName(input.name);
  if (input.bytes.length > MAX_UPLOAD_BYTES) throw new FilesRefused('too-big');
  if (input.version !== undefined && typeof input.version !== 'string') throw new UploadRefused('bad-data');

  const rawPlace = placePath(roots, folderAsked.place);
  const rawStat = await lstat(rawPlace).catch((e) => {
    throw mapError(e, false);
  });
  if (rawStat.isSymbolicLink()) throw new FilesRefused('not-shown');
  const { path: top, k } = await resolved(roots, { place: folderAsked.place, path: '' }, 'folder');
  const folder = await locate(roots, folderAsked, 'folder');
  if (folder !== resolve(top, folderAsked.path)) throw new FilesRefused('not-shown');

  const wanted = join(folder, name);
  const closed = (path: string) => !shown(path, k) || holdsKeys(path);
  if (!shown(folder, k) || closed(wanted) || closed(join(folder, asDisk(name)))) throw new FilesRefused('not-shown');
  const owner = await ownerOf(roots, folder);
  if (owner.readOnly || (await ownerOf(roots, wanted)).readOnly) throw new FilesRefused('read-only');
  if (k.projects.some((p) => inside(folder, p)) && names(wanted, owner.path).includes('node_modules'))
    throw new FilesRefused('packages');

  const existing = await inspectExisting(wanted);
  // The disk may have it under another spelling (README.md for readme.md): that is the file, and keeps its name.
  const target = existing
    ? await realpath(wanted).catch((e) => {
        throw mapError(e, false);
      })
    : wanted;
  if (dirname(target) !== folder || closed(target)) throw new FilesRefused('not-shown');
  const tools = k.projects.some((p) => inside(folder, p)) ? toolsRun(target, owner) : {};
  const exists = (now: { info: Stats; version: string }) =>
    new UploadRefused('exists', now.version, { ...(now.info.mode & 0o111 ? { runs: true } : {}), ...tools });
  if (input.version === undefined) {
    if (existing) throw exists(existing);
  } else if (!existing || existing.version !== input.version) {
    throw new FilesRefused('changed');
  }

  // One for each name, as a save has: two uploads of it never cross, and the next one removes what a killed one left.
  const temp = join(folder, `.nerv-upload-${createHash('sha256').update(asDisk(name)).digest('hex').slice(0, 16)}`);
  const left = await lstat(temp).catch(() => undefined);
  if (left && Date.now() - left.mtimeMs > LEFT_OVER_MS) await unlink(temp).catch(() => {});
  const making = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
  const file = await openReal(temp, making, existing ? 0o600 : 0o644).catch((e) => {
    throw mapError(e, true);
  });
  try {
    try {
      // Who may read and run the old one, as after a save; no set-id bit.
      if (existing) await file.chmod(existing.info.mode & 0o777);
      await file.writeFile(input.bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    if ((await realpath(folder)) !== folder) throw new FilesRefused('not-shown');
    if (input.version === undefined) {
      try {
        await link(temp, target);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
          const raced = await inspectExisting(target);
          if (raced) throw exists(raced);
          throw new FilesRefused('changed');
        }
        throw e;
      }
      await unlink(temp).catch(() => {});
    } else {
      const again = await inspectExisting(target);
      if (!again || again.info.ino !== existing!.info.ino || again.version !== input.version)
        throw new FilesRefused('changed');
      await rename(temp, target);
    }
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw mapError(e, true);
  }
  const version = createHash('sha256').update(input.bytes).digest('hex');
  return {
    name: basename(target),
    path: relative(top, target).replaceAll('\\', '/'),
    size: input.bytes.length,
    version,
    ...tools,
  };
}

interface ApartRequest {
  roots: FileRoots;
  place: string;
  path: string;
  name: string;
  data: string;
  version?: string;
}
type ApartAnswer =
  | { done: FileUploaded }
  | { refused: FilesRefused['code'] }
  | { uploadRefused: UploadRefused['code']; version?: string; about?: FileInPlace };

/** Runs the upload in a short-lived process of its own so a hung disk never stalls the server. */
export async function uploadApart(
  roots: FileRoots,
  input: { place: unknown; path: unknown; name: unknown; data: unknown; version?: unknown },
  { execArgv = [] }: { execArgv?: string[] } = {},
): Promise<FileUploaded> {
  if (isRemote(input.place) || input.place === INSTALL_PLACE) throw new FilesRefused('read-only');
  const folderAsked = asked({ place: input.place, path: input.path });
  const name = plainName(input.name);
  decodeBytes(input.data);
  if (input.version !== undefined && typeof input.version !== 'string') throw new UploadRefused('bad-data');
  placePath(roots, folderAsked.place);
  const request: ApartRequest = {
    roots,
    place: folderAsked.place,
    path: folderAsked.path,
    name,
    data: input.data as string,
    ...(input.version !== undefined && { version: input.version }),
  };
  const { answer } = askApart<ApartAnswer>(import.meta.url, CHILD_FLAG, request, {
    ms: UPLOAD_MS,
    threads: 8,
    execArgv,
  });
  let result: ApartAnswer;
  try {
    result = await answer;
  } catch {
    throw new FilesRefused('silent');
  }
  if ('uploadRefused' in result) throw new UploadRefused(result.uploadRefused, result.version, result.about);
  if ('refused' in result) throw new FilesRefused(result.refused);
  return result.done;
}

/** `POST /api/files/upload`, called from `handleFilesRoute` with the same auth and ledger rules as `/write`. */
export async function handleFileUpload(
  roots: FileRoots,
  req: IncomingMessage,
  who: () => { device: string } | undefined,
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>,
  reply: (status: number, value: unknown) => void,
  saves: Recorder<FileSave>,
): Promise<void> {
  try {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BODY) throw new FilesRefused('too-big');
    let value: Record<string, unknown>;
    try {
      value = await readBody(req, MAX_UPLOAD_BODY);
    } catch (e) {
      if (e instanceof Error && e.message === 'Request too large.') throw new FilesRefused('too-big');
      throw new UploadRefused('bad-data');
    }
    if (!who()) throw new FilesRefused('off');
    if (Object.keys(value).some((k) => !['place', 'path', 'name', 'data', 'version'].includes(k)))
      throw new UploadRefused('bad-data');
    const { place, path, name, data, version } = value;
    if (isRemote(place) || place === INSTALL_PLACE) throw new FilesRefused('read-only');
    const folderAsked = asked({ place, path });
    const safeName = plainName(name);
    const bytes = decodeBytes(data);
    if (version !== undefined && typeof version !== 'string') throw new UploadRefused('bad-data');
    const device = who()!.device;
    const label =
      filePlaces(roots)
        .find((p) => p.id === folderAsked.place)
        ?.label.slice(0, 200) ?? 'NERV';
    const relPath = (folderAsked.path ? `${folderAsked.path}/${safeName}` : safeName).slice(0, 4096);
    const note = (ok: boolean, savedPath = relPath) =>
      recorded(saves, { label, path: savedPath.slice(0, 4096), size: bytes.length, device, ok }).catch((e: Error) =>
        console.error(`An uploaded file is not in the ledger: ${e.message}`),
      );
    try {
      const uploaded = await uploadApart(roots, {
        place: folderAsked.place,
        path: folderAsked.path,
        name: safeName,
        data,
        ...(version !== undefined && { version }),
      });
      await note(true, uploaded.path);
      reply(200, uploaded);
    } catch (e) {
      if (e instanceof FilesRefused && e.code === 'silent') await note(false);
      throw e;
    }
  } catch (e) {
    if (e instanceof UploadRefused) {
      reply(e.status, { error: e.message, code: e.code, ...(e.version && { version: e.version }), ...e.about });
      return;
    }
    throw e;
  }
}

answerApart<ApartRequest>(CHILD_FLAG, async ({ roots, place, path, name, data, version }) => {
  try {
    const bytes = decodeBytes(data);
    return { done: await within(UPLOAD_MS, uploadFile(roots, { place, path, name, bytes, version })) };
  } catch (e) {
    const err = mapError(e, false);
    if (err instanceof UploadRefused)
      return {
        uploadRefused: err.code,
        ...(err.version !== undefined && { version: err.version }),
        ...(err.about && { about: err.about }),
      };
    return { refused: err.code };
  }
});
