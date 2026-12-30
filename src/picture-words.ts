import type { Lang } from './lang.ts';
import { detectPhotoMime } from './photos.ts';
import { MAX_PICTURE_BYTES, MAX_PICTURE_PIXELS } from './picture-limits.ts';

/** What the owner reads about a picture he gives to Misato, and what makes a file one that can be read. */
const WORDS = {
  it: {
    ask: "Che cosa c'è in questa immagine?",
    noModel:
      'Su questo computer non c’è un modello che legge le immagini, quindi non ho guardato la tua. Non l’ho mandata da nessuna parte.',
    off: 'Ollama non risponde su questo computer, quindi non ho potuto guardare l’immagine. Non l’ho mandata da nessuna parte.',
    failed: 'Non sono riuscita a leggere l’immagine su questo computer. Non l’ho mandata da nessuna parte. Riprova.',
    type: 'Posso leggere solo immagini PNG, JPEG o WebP.',
    size: 'L’immagine è troppo grande. Ritaglia la parte che ti interessa e mandami quella.',
    fetch: 'Non sono riuscita a prendere l’immagine da Telegram. Mandamela di nuovo.',
    gone: 'Questa immagine non c’è più: tengo quelle della chat solo per qualche giorno. Mandamela di nuovo.',
  },
  en: {
    ask: 'What is in this picture?',
    noModel:
      'No model on this computer can read pictures, so I have not looked at yours. I have not sent it anywhere else.',
    off: 'Ollama does not answer on this computer, so I could not look at the picture. I have not sent it anywhere else.',
    failed: 'I could not read the picture on this computer. I have not sent it anywhere else. Try again.',
    type: 'I can only read PNG, JPEG or WebP pictures.',
    size: 'The picture is too large. Crop the part that matters and send me that.',
    fetch: 'I could not get the picture from Telegram. Send it to me again.',
    gone: 'That picture is gone: I keep the ones from the chat only for a few days. Send it to me again.',
  },
} as const satisfies Record<Lang, Record<string, string>>;

export type PictureRefusal = Exclude<keyof (typeof WORDS)['en'], 'ask' | 'fetch'>;
/** Everything said about a picture, in one language. */
export const pictureWords = (language: Lang): Readonly<Record<keyof (typeof WORDS)['en'], string>> => WORDS[language];

/** Width and height as the file's header says them, or null when it does not. */
export function pictureSize(bytes: Buffer): { width: number; height: number } | null {
  try {
    const type = detectPhotoMime(bytes);
    if (type === 'image/png') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (type === 'image/webp') {
      const kind = bytes.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      const bits = bytes.readUInt32LE(21); // VP8L: two 14-bit sides, each less one
      return kind === 'VP8L' ? { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } : null;
    }
    // JPEG: from one segment to the next, up to the one that starts the frame.
    for (let at = 2; type && bytes[at] === 0xff; at += 2 + bytes.readUInt16BE(at + 2)) {
      while (bytes[at + 1] === 0xff) at++;
      const marker = bytes[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    }
  } catch {
    // A header cut short.
  }
  return null;
}

/** Why this file cannot be read as a picture; undefined when it can. */
export function refusalOf(picture: Buffer): PictureRefusal | undefined {
  if (picture.length > MAX_PICTURE_BYTES) return 'size';
  const size = pictureSize(picture);
  if (!size?.width || !size.height) return 'type';
  return size.width * size.height > MAX_PICTURE_PIXELS ? 'size' : undefined;
}
