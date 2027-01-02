import type { ChatPictures } from './chat-pictures.ts';
import type { DocumentStore } from './documents.ts';
import { requestLanguage } from './misato.ts';
import { builtinPackRegistry } from './packs.ts';
import { MAX_PHOTO_BYTES, type PhotoOwnerKind, type PhotoStore } from './photos.ts';
import { jpegTurn } from './picture-limits.ts';
import { pictureWords } from './picture-words.ts';
import type { StoreApi } from './runtime-api.ts';
import type { TelegramApi } from './telegram.ts';

/** The part of a Telegram message that brings a picture. */
export interface TelegramPicture {
  photo?: { file_id: string; file_size?: number; width: number; height: number }[];
  /** F-142-T03: a file as it is; Telegram makes smaller copies of a photo, and small text suffers. */
  document?: { file_id: string; file_size?: number; mime_type?: string };
}
type PictureFile = { file_id: string; file_size?: number; mime_type?: string };

/** The file to read: the document, or the largest copy of the photo that is not too large. */
export function photoFile(m: TelegramPicture): PictureFile | undefined {
  if (m.document) return m.document;
  const sizes = [...(m.photo ?? [])].sort((a, b) => b.width * b.height - a.width * a.height);
  return sizes.find((p) => (p.file_size ?? 0) <= MAX_PHOTO_BYTES) ?? sizes[0];
}

/**
 * A picture from the owner: with an attach caption it goes to that recipe, crash, part or battery; any other is kept
 * for Misato, who is then asked about it (its ID). `said`: what the owner reads when there is nothing to ask.
 */
export async function readPhoto(
  api: TelegramApi,
  store: StoreApi,
  file: PictureFile,
  rawCaption: string,
  signal: AbortSignal,
): Promise<{ id: string } | { said: string }> {
  const s = store as StoreApi & { documents?: DocumentStore; photos?: PhotoStore; pictures?: ChatPictures };
  const parsed = parsePhotoCaption(rawCaption);
  if (!parsed) {
    const words = pictureWords(requestLanguage(rawCaption, [], store.language?.()));
    if (file.mime_type !== undefined && !file.mime_type.startsWith('image/')) return { said: words.type };
    if ((file.file_size ?? 0) > MAX_PHOTO_BYTES) return { said: words.size };
    if (!s.pictures) return { said: 'The agent loop is not available.' };
    const bytes = await api.downloadFile(file.file_id, MAX_PHOTO_BYTES, signal).catch(() => undefined);
    // Its turn would go with its hidden data. Telegram turns a photo itself, and the page does before it sends one.
    if (bytes && jpegTurn(bytes) !== 1) return { said: words.turned };
    const kept = bytes && s.pictures.keep(bytes);
    if (!kept) return { said: words.fetch };
    return 'id' in kept ? kept : { said: words[kept.refused] };
  }
  if (!s.photos) return { said: 'Photo storage is not available here.' };
  const target = resolveTelegramPhotoTarget(s, parsed);
  if (!target) return { said: `No unique ${parsed.ownerKind} matching "${parsed.query}".` };
  if ((file.file_size ?? 0) > MAX_PHOTO_BYTES) return { said: `Photo exceeds the ${MAX_PHOTO_BYTES} byte limit.` };
  try {
    const saved = s.photos.attach({
      ownerKind: parsed.ownerKind,
      ownerId: target.id,
      stepIndex: parsed.stepIndex,
      bytes: await api.downloadFile(file.file_id, MAX_PHOTO_BYTES, signal),
      caption: parsed.caption,
    });
    const where = saved.stepIndex !== null ? ` (step ${saved.stepIndex + 1})` : '';
    return { said: `Attached photo to "${target.label}"${where}: ${saved.url}` };
  } catch (e) {
    return { said: `Photo could not be attached: ${e instanceof Error ? e.message : 'invalid photo'}` };
  }
}

export interface ParsedPhotoCaption {
  ownerKind: PhotoOwnerKind;
  query: string;
  stepIndex: number | null;
  caption: string;
}

const CAPTION_KIND: Readonly<Record<string, PhotoOwnerKind>> = {
  recipe: 'recipe',
  ricetta: 'recipe',
  crash: 'crash',
  part: 'part',
  parte: 'part',
  battery: 'battery',
  batteria: 'battery',
};

/** Parses a Telegram photo caption for a recipe, crash, part, or battery. */
export function parsePhotoCaption(raw: string): ParsedPhotoCaption | null {
  const trimmed = raw.trim();
  const m = /^(recipe|ricetta|crash|part|parte|battery|batteria)\s*:\s*(.+)$/i.exec(trimmed);
  if (!m) return null;
  const ownerKind = CAPTION_KIND[m[1]!.toLowerCase()]!;
  let rest = m[2]!.trim();
  let stepIndex: number | null = null;
  if (ownerKind === 'recipe') {
    const stepMatch = /\s+(?:step|passaggio)\s+(\d+)\s*$/i.exec(rest);
    if (stepMatch) {
      const n = Number(stepMatch[1]);
      if (!Number.isInteger(n) || n < 1) return null;
      stepIndex = n - 1;
      rest = rest.slice(0, stepMatch.index).trim();
    }
  }
  if (!rest) return null;
  return { ownerKind, query: rest, stepIndex, caption: trimmed };
}

function resolveTelegramPhotoTarget(
  s: { documents?: DocumentStore },
  parsed: ParsedPhotoCaption,
): { id: string; label: string } | undefined {
  if (parsed.ownerKind === 'recipe' && s.documents) {
    const exact = s.documents.get(parsed.query);
    const matches = exact ? [exact] : s.documents.recall(parsed.query);
    const doc = exact ?? (matches.length === 1 ? matches[0]! : undefined);
    return doc ? { id: doc.id, label: doc.title } : undefined;
  }
  return builtinPackRegistry.resolveTelegramPhoto(s, parsed.ownerKind, parsed.query);
}
