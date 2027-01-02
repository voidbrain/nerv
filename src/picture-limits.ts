/** What a picture given to Misato may be: read by the page before it is sent and by NERV when it comes in. No imports. */
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** Above this the text gets too small for one kind of model and the picture too long for the other. */
export const MAX_PICTURE_PIXELS = 10_000_000;
/** The name a stored picture has, as a pattern. */
export const PICTURE_ID = '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';

/**
 * How a JPEG has to be turned to stand upright: the EXIF orientation, 1 to 8; 1 when it says none. The turn is hidden
 * data and goes with the rest of it, so the page turns the picture itself before sending it.
 */
export function jpegTurn(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (view.getUint16(0) !== 0xffd8) return 1;
    for (let at = 2; view.getUint8(at) === 0xff; at += 2 + view.getUint16(at + 2)) {
      if (view.getUint8(at + 1) === 0xda) return 1;
      if (view.getUint8(at + 1) !== 0xe1 || view.getUint32(at + 4) !== 0x45786966) continue; // "Exif"
      const tiff = at + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const list = tiff + view.getUint32(tiff + 4, little);
      for (let n = 0; n < view.getUint16(list, little); n++) {
        const entry = list + 2 + n * 12;
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const turn = view.getUint16(entry + 8, little);
        return turn >= 1 && turn <= 8 ? turn : 1;
      }
    }
  } catch {
    // Cut short: nothing is known of its turn.
  }
  return 1;
}
