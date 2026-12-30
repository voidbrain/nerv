import { crc32, deflateSync } from 'node:zlib';

/** Pictures drawn by the tests, with hidden data of invented words put into them. */
export const HIDDEN = ['INVENTED-PLACE', 'INVENTED-COMMENT', 'INVENTED-THUMBNAIL', 'INVENTED-PROFILE', 'INVENTED-TAIL'];
const words = (n: number) => Buffer.from(HIDDEN[n]!, 'latin1');

const pngPart = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
/** A drawn window: a grey title bar over white. `hidden` adds what a camera or a program may write into the file. */
export function drawnPng(width = 320, height = 200, hidden = false): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.writeUInt8(8, 8); // 8 bits a pixel, greyscale
  const rows = Buffer.alloc((width + 1) * height, 255);
  for (let y = 0; y < height; y++) {
    rows[y * (width + 1)] = 0;
    if (y < 20) rows.fill(90, y * (width + 1) + 1, (y + 1) * (width + 1));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngPart('IHDR', head),
    ...(hidden
      ? [
          pngPart('eXIf', words(0)),
          pngPart('tEXt', Buffer.concat([Buffer.from('Comment\0'), words(1)])),
          pngPart('zzZz', words(2)),
          pngPart('iCCP', words(3)),
        ]
      : []),
    pngPart('IDAT', deflateSync(rows)),
    pngPart('IEND', Buffer.alloc(0)),
    ...(hidden ? [words(4)] : []),
  ]);
}

const jpegPart = (marker: number, data: Buffer) => {
  const out = Buffer.alloc(data.length + 4);
  out.writeUInt16BE(0xff00 | marker, 0);
  out.writeUInt16BE(data.length + 2, 2);
  data.copy(out, 4);
  return out;
};
/** An EXIF part with only the turn of the picture, and invented words after it. */
export const exif = (turn: number): Buffer => {
  const list = Buffer.from('45786966000049492a0008000000010012010300010000000100000000000000', 'hex');
  list.writeUInt16LE(turn, 24);
  return Buffer.concat([list, words(0), words(2)]);
};
/** A grey square of 8 by 8, the smallest whole JPEG: every table has one entry. */
export function drawnJpeg(hidden = false, turn = 1): Buffer {
  const one = (kind: number) => Buffer.concat([Buffer.from([kind, 1]), Buffer.alloc(15), Buffer.from([0])]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(hidden
      ? [jpegPart(0xe1, exif(turn)), jpegPart(0xe2, words(3)), jpegPart(0xfe, words(1)), jpegPart(0xee, words(0))]
      : []),
    jpegPart(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
    jpegPart(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0])),
    jpegPart(0xc4, one(0x00)),
    jpegPart(0xc4, one(0x10)),
    jpegPart(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x3f, 0xff, 0xd9]),
    ...(hidden ? [words(4)] : []),
  ]);
}

/** One dot as WebP; with `hidden` in the longer form that can hold more than the picture. */
export function drawnWebp(hidden = false): Buffer {
  const dot = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
  if (!hidden) return dot;
  const part = (type: string, data: Buffer) => {
    const head = Buffer.from(type + '\0\0\0\0', 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const body = Buffer.concat([
    Buffer.from('WEBP'),
    part('VP8X', Buffer.from([0x2c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), // it says: a profile, EXIF and XMP
    part('ICCP', words(3)),
    dot.subarray(12),
    part('EXIF', words(0)),
    part('XMP ', words(1)),
  ]);
  const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, words(4)]);
}
