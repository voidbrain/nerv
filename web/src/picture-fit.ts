import { jpegTurn, MAX_PICTURE_BYTES, MAX_PICTURE_PIXELS } from '../../src/picture-limits.ts';

/** NERV reads these; the browser draws any other picture it knows again as a JPEG. */
const READ = ['image/png', 'image/jpeg', 'image/webp'];

export interface FittedPicture {
  blob: Blob;
  /** It had too many points and is now smaller, so small text is harder to read. */
  smaller: boolean;
}

/**
 * F-142-T05: a picture as NERV takes it. It goes as it is when it can. A file that is too large changes its format
 * before its size; only one with too many points is made smaller. A phone photo is turned upright, because its turn is
 * hidden data that NERV leaves out. Rejects when the browser cannot draw it.
 */
export async function fitPicture(file: Blob): Promise<FittedPicture> {
  const drawn = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const points = drawn.width * drawn.height;
    const smaller = points > MAX_PICTURE_PIXELS;
    const upright = file.type !== 'image/jpeg' || jpegTurn(new Uint8Array(await file.arrayBuffer())) === 1;
    if (!smaller && upright && file.size <= MAX_PICTURE_BYTES && READ.includes(file.type))
      return { blob: file, smaller };
    const scale = smaller ? Math.sqrt(MAX_PICTURE_PIXELS / points) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(drawn.width * scale);
    canvas.height = Math.floor(drawn.height * scale);
    const pen = canvas.getContext('2d')!;
    // A JPEG has no see-through parts: they become paper, not black.
    pen.fillStyle = 'white';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(drawn, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.8, 0.6]) {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_PICTURE_BYTES) return { blob, smaller };
    }
    throw new Error('Too large.');
  } finally {
    drawn.close();
  }
}

/** The bytes of a file as text, for a JSON body. */
export const base64 = (blob: Blob): Promise<string> =>
  new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done((reader.result as string).split(',')[1] ?? '');
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
