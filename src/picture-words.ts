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
    turned: 'La foto è salvata girata di lato e così la leggerei male. Mandamela come foto, non come file.',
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
    turned: 'The photo is saved lying on its side, and I would misread it. Send it to me as a photo, not as a file.',
    gone: 'That picture is gone: I keep the ones from the chat only for a few days. Send it to me again.',
  },
} as const satisfies Record<Lang, Record<string, string>>;

export type PictureRefusal = Exclude<keyof (typeof WORDS)['en'], 'ask' | 'fetch' | 'turned'>;
/** Everything said about a picture, in one language. */
export const pictureWords = (language: Lang): Readonly<Record<keyof (typeof WORDS)['en'], string>> => WORDS[language];

/** Width and height as the file's header says them, or null when it does not. */
export function pictureSize(bytes: Buffer): Size | null {
  try {
    const type = detectPhotoMime(bytes);
    if (type === 'image/png') return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (type === 'image/webp') {
      const kind = bytes.toString('latin1', 12, 16);
      if (kind === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (kind === 'VP8 ') return vp8(bytes, 20);
      return kind === 'VP8L' ? vp8l(bytes, 20) : null;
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

type Size = { width: number; height: number };
const vp8 = (bytes: Buffer, at: number): Size => ({
  width: bytes.readUInt16LE(at + 6) & 0x3fff,
  height: bytes.readUInt16LE(at + 8) & 0x3fff,
});
/** VP8L: two 14-bit sides, each less one. */
const vp8l = (bytes: Buffer, at: number): Size => {
  const bits = bytes.readUInt32LE(at + 1);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
};

/** The size of each frame inside a WebP: what is drawn, whatever the file says of itself. None for another type. */
function framesOf(bytes: Buffer): Size[] {
  const frames: Size[] = [];
  if (detectPhotoMime(bytes) !== 'image/webp') return frames;
  for (let at = 12; at + 8 <= bytes.length;) {
    const kind = bytes.toString('latin1', at, at + 4);
    if (kind === 'VP8 ') frames.push(vp8(bytes, at + 8));
    if (kind === 'VP8L') frames.push(vp8l(bytes, at + 8));
    const size = bytes.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return frames;
}

/** Why this file cannot be read as a picture; undefined when it can. */
export function refusalOf(picture: Buffer): PictureRefusal | undefined {
  if (picture.length > MAX_PICTURE_BYTES) return 'size';
  const size = pictureSize(picture);
  if (!size?.width || !size.height) return 'type';
  let frames: Size[];
  try {
    frames = framesOf(picture);
  } catch {
    return 'type'; // cut short
  }
  if ([size, ...frames].some((s) => s.width * s.height > MAX_PICTURE_PIXELS)) return 'size';
  return frames.every((f) => f.width === size.width && f.height === size.height) ? undefined : 'type';
}
