import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanPicture } from './picture-clean.ts';
import { MAX_PICTURE_BYTES, PICTURE_ID } from './picture-limits.ts';
import { refusalOf, type PictureRefusal } from './picture-words.ts';

/** How long a picture given to Misato is kept, unless the owner sets `chatPictureDays` in config.json. */
export const PICTURE_DAYS = 7;
const DAY_MS = 86_400_000;
export function validatePictureDays(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 365)
    throw new Error('Invalid chatPictureDays: a whole number of days from 1 to 365.');
  return value as number;
}
const isId = new RegExp(PICTURE_ID);

/**
 * F-142-T03: the pictures given to Misato, in files that only the owner's user reads, without their hidden data and
 * for a few days (docs/decisions/vision-in-chat.md). A request names one by its ID; its time is the file's own and its
 * SHA-256 is kept with the request. No name, no words and no content of a picture goes in a log.
 */
export class ChatPictures {
  private readonly folder: string;
  constructor(home: string) {
    this.folder = join(home, 'chat-pictures');
  }

  keep(bytes: Buffer): { id: string } | { refused: PictureRefusal } {
    if (bytes.length > MAX_PICTURE_BYTES) return { refused: 'size' };
    const clean = cleanPicture(bytes);
    const refused = clean ? refusalOf(clean) : 'type';
    if (!clean || refused) return { refused: refused ?? 'type' };
    const id = randomUUID();
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.folder, id), clean, { mode: 0o600, flag: 'wx' });
    return { id };
  }

  /** The picture and its SHA-256; undefined for one that is gone or never was. */
  read(id: string): { bytes: Buffer; sha256: string } | undefined {
    if (!isId.test(id)) return undefined;
    try {
      const bytes = readFileSync(join(this.folder, id));
      return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  /** Deletes what is older than `days`; the number deleted. */
  sweep(days: number, now = Date.now()): number {
    let names: string[];
    try {
      names = readdirSync(this.folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw e;
    }
    const old = names.filter(
      (name) => isId.test(name) && statSync(join(this.folder, name)).mtimeMs < now - days * DAY_MS,
    );
    for (const name of old) rmSync(join(this.folder, name), { force: true });
    return old.length;
  }
}
