import { crc32 } from 'node:zlib';
import { detectPhotoMime } from './photos.ts';

/**
 * F-142-T03: a picture without its hidden data: the place, the camera, the author, the time, thumbnails, comments, the
 * colour profile and whatever follows its end. Only the parts that draw it are copied, and those as they are. Undefined
 * when the file is not a picture that can be drawn from start to end.
 */
export function cleanPicture(bytes: Buffer): Buffer | undefined {
  try {
    const type = detectPhotoMime(bytes);
    if (type === 'image/png') return cleanPng(bytes);
    if (type === 'image/jpeg') return cleanJpeg(bytes);
    if (type === 'image/webp') return cleanWebp(bytes);
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
  }
  return undefined;
}

function cleanPng(bytes: Buffer): Buffer | undefined {
  const kept = [bytes.subarray(0, 8)];
  let drawn = false;
  for (let at = 8; ;) {
    const end = at + 12 + bytes.readUInt32BE(at);
    if (end > bytes.length) return undefined;
    const type = bytes.toString('latin1', at + 4, at + 8);
    // A part whose own sum is wrong is not one that a drawing program wrote.
    if (crc32(bytes.subarray(at + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return undefined;
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(type)) kept.push(bytes.subarray(at, end));
    drawn ||= type === 'IDAT';
    if (type === 'IEND') return drawn ? Buffer.concat(kept) : undefined;
    at = end;
  }
}

/** Adobe's mark alone says how the colours of some files are mixed; its other parts are not needed. */
const isAdobe = (part: Buffer) => part.length === 16 && part.toString('latin1', 4, 9) === 'Adobe';

function cleanJpeg(bytes: Buffer): Buffer | undefined {
  const kept = [bytes.subarray(0, 2)];
  let drawn = false;
  for (let at = 2; ;) {
    if (bytes.readUInt8(at) !== 0xff) return undefined;
    while (bytes.readUInt8(at + 1) === 0xff) at++;
    const marker = bytes.readUInt8(at + 1);
    if (marker === 0xd9) return drawn ? Buffer.concat([...kept, bytes.subarray(at, at + 2)]) : undefined;
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    if (end > bytes.length) return undefined;
    const part = bytes.subarray(at, end);
    // C0 to CF start the frame and hold its codes; DB, DC and DD are its tables, lines and restarts; DA is the scan.
    const draws = (marker >= 0xc0 && marker <= 0xcf) || (marker >= 0xda && marker <= 0xdd);
    if (draws || (marker === 0xee && isAdobe(part))) kept.push(part);
    at = end;
    if (marker !== 0xda) continue;
    // The scan's own data goes on to the next mark that is neither a written-out FF nor a restart.
    while (bytes.readUInt8(at) !== 0xff || bytes.readUInt8(at + 1) === 0 || (bytes.readUInt8(at + 1) & 0xf8) === 0xd0)
      at++;
    kept.push(bytes.subarray(end, at));
    drawn = true;
  }
}

function cleanWebp(bytes: Buffer): Buffer | undefined {
  const kept: Buffer[] = [];
  let drawn = false;
  const last = Math.min(bytes.length, 8 + bytes.readUInt32LE(4));
  for (let at = 12; at + 8 <= last;) {
    const type = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const end = at + 8 + size + (size % 2);
    if (end > bytes.length) return undefined;
    if (type === 'VP8X') {
      const head = Buffer.from(bytes.subarray(at, end));
      head.writeUInt8(head.readUInt8(8) & 0x10, 8); // of its marks only the one for see-through parts still holds
      kept.push(head);
    } else if (['ALPH', 'VP8 ', 'VP8L'].includes(type)) kept.push(bytes.subarray(at, end));
    drawn ||= type === 'VP8 ' || type === 'VP8L';
    at = end;
  }
  if (!drawn) return undefined;
  const body = Buffer.concat(kept);
  const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}
