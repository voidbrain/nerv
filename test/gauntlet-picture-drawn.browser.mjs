// @ts-check
// The pictures of the Gauntlet pack nerv-picture, drawn in Chrome: a whole screen is as large as the owner's, a crop is
// a part of it, each is within what NERV takes, and none but the empty one is empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawPicture, readPictureCases } from '../tools/gauntlet-picture-pack.mjs';
import { refusalOf, pictureSize } from '../src/picture-words.ts';

test('each picture of the pack is drawn at its size', { timeout: 300000 }, () => {
  const empty = drawPicture({ scene: 'empty', values: {} }).length;
  for (const c of readPictureCases()) {
    const picture = drawPicture(c.picture);
    const part = c.picture.window;
    assert.deepEqual(
      pictureSize(picture),
      part ? { width: part.width * 2, height: part.height * 2 } : { width: 3456, height: 2234 },
      c.id,
    );
    assert.equal(refusalOf(picture), undefined, c.id);
    if (c.picture.scene !== 'empty' && !part) assert.ok(picture.length > empty + 5000, c.id);
  }
});
