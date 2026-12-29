/** F-174-T75: placement band below the terminals controls, preset row counts, and quarter picking inside a band. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeCell } from '../src/terminal-windows.ts';
import {
  FALLBACK_BAND_SHARE,
  FULL_BAND,
  MIN_WINDOW_ROW_PX,
  PLACEMENT_GAP_PX,
  freeCellInBand,
  placeNew,
  inBand,
  placementBand,
  presetRows,
} from '../web/src/windows-placement.ts';

const approx = (actual: number, expected: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''}: ${actual} vs ${expected}`);

test('placementBand starts below the controls bar with a gap when enough room remains', () => {
  assert.equal(MIN_WINDOW_ROW_PX, 240);
  assert.equal(FALLBACK_BAND_SHARE, 0.6);
  assert.equal(PLACEMENT_GAP_PX, 8);

  const band = placementBand(64, 836, 184, 1);
  // clearPx = 184 + 8 - 64 = 128; available = 708 >= 240.
  approx(band.y, 128 / 836, 'y share');
  approx(band.height, 708 / 836, 'height share');
  approx(band.y + band.height, 1, 'reaches bottom of area');

  // Exact 240 px boundary keeps the space below the bar.
  const exact = placementBand(60, 400, 212, 1);
  // clearPx = 212 + 8 - 60 = 160; available = 240 === 240.
  approx(exact.y, 0.4);
  approx(exact.height, 0.6);
});

test('placementBand uses the lower 60% when the room below the bar is too small', () => {
  // clearPx = 260 + 8 - 64 = 204; available = 196 < 240; rawY = 0.51 > 0.4 -> lower 60%.
  const tight = placementBand(64, 400, 260, 1);
  approx(tight.y, 0.4, 'falls back to y=0.4');
  approx(tight.height, 0.6, 'falls back to 60% height');

  // Multi-row preset (2 rows need 480 px): available = 296 < 480, rawY = 0.408 -> lower 60%.
  const twoRows = placementBand(64, 500, 260, 2);
  approx(twoRows.y, 0.4);
  approx(twoRows.height, 0.6);

  // When the space below the bar is already more than 60% of the area, keep it instead of shrinking.
  const roomyShort = placementBand(64, 500, 160, 2);
  // clearPx = 104, rawY = 0.208 <= 0.4, available = 396 < 480 -> keeps y=0.208, height=0.792.
  approx(roomyShort.y, 104 / 500);
  approx(roomyShort.height, 396 / 500);

  // Bar pushed past the bottom of the viewport still falls back inside the area.
  const below = placementBand(64, 400, 600, 1);
  approx(below.y, 0.4);
  approx(below.height, 0.6);
});

test('placementBand returns the full area when there is no bar or it scrolled above the area', () => {
  assert.deepEqual(placementBand(64, 836, null), FULL_BAND);
  assert.deepEqual(placementBand(64, 0, 184), FULL_BAND);
  assert.deepEqual(placementBand(64, -100, 184), FULL_BAND);
  assert.deepEqual(placementBand(64, Number.NaN, 184), FULL_BAND);
  assert.deepEqual(placementBand(64, 836, 56), FULL_BAND);
  assert.deepEqual(placementBand(64, 836, -20), FULL_BAND);
});

test('inBand maps fractional places into the vertical band without changing x or width', () => {
  const band = { y: 0.2, height: 0.8 };
  const top = inBand({ id: 'a', x: 0, y: 0, width: 0.5, height: 0.5 }, band);
  assert.equal(top.id, 'a');
  assert.equal(top.x, 0);
  assert.equal(top.width, 0.5);
  approx(top.y, 0.2);
  approx(top.height, 0.4);

  const bottom = inBand({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, band);
  assert.equal(bottom.x, 0.5);
  assert.equal(bottom.width, 0.5);
  approx(bottom.y, 0.6);
  approx(bottom.height, 0.4);
});

test('presetRows matches Bricks presetLayout row counts', () => {
  assert.equal(presetRows('one', 0), 1);
  assert.equal(presetRows('one', 1), 1);
  assert.equal(presetRows('one', 3), 3);

  assert.equal(presetRows('side', 0), 1);
  assert.equal(presetRows('side', 1), 1);
  assert.equal(presetRows('side', 4), 1);

  assert.equal(presetRows('grid', 0), 1);
  assert.equal(presetRows('grid', 1), 1);
  assert.equal(presetRows('grid', 2), 1);
  assert.equal(presetRows('grid', 3), 2);
  assert.equal(presetRows('grid', 4), 2);
  assert.equal(presetRows('grid', 5), 3);
});

test('freeCellInBand fills the band first, then free quarters inside the band', () => {
  const band = { y: 0.2, height: 0.8 };
  const first = freeCellInBand([], band);
  assert.ok(first);
  assert.equal(first.x, 0);
  approx(first.y, 0.2);
  assert.equal(first.width, 1);
  approx(first.height, 0.8);

  // A window filling the whole band leaves no free quarter.
  assert.equal(freeCellInBand([{ x: 0, y: 0.2, width: 1, height: 0.8 }], band), undefined);

  // Three quarters inside the band leave the fourth quarter inside the band.
  const fourth = freeCellInBand(
    [
      { x: 0, y: 0.2, width: 0.5, height: 0.4 },
      { x: 0.5, y: 0.2, width: 0.5, height: 0.4 },
      { x: 0, y: 0.6, width: 0.5, height: 0.4 },
    ],
    band,
  );
  assert.ok(fourth);
  assert.equal(fourth.x, 0.5);
  approx(fourth.y, 0.6);
  assert.equal(fourth.width, 0.5);
  approx(fourth.height, 0.4);

  // A window dragged completely above the band leaves the band free.
  const above = freeCellInBand([{ x: 0, y: 0, width: 0.5, height: 0.15 }], band);
  assert.ok(above);
  assert.equal(above.x, 0);
  approx(above.y, 0.2);
  assert.equal(above.width, 1);
  approx(above.height, 0.8);

  // Under FULL_BAND, freeCellInBand matches freeCell.
  const existing = [{ x: 0, y: 0, width: 0.5, height: 1 }];
  assert.deepEqual(freeCellInBand(existing, FULL_BAND), freeCell(existing));
});

test('F-174-T100: a new window takes free room or opens on top; it is never where another stands', () => {
  const at = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const all = at(0, 0, 1, 1);
  assert.deepEqual(placeNew([], FULL_BAND), all);
  assert.deepEqual(placeNew([], FULL_BAND, { files: true }), at(0, 0, 1 / 3, 1));
  assert.deepEqual(placeNew([at(0.5, 0, 0.5, 1)], FULL_BAND), at(0, 0, 0.5, 0.5), 'the first free quarter');
  assert.deepEqual(
    placeNew([at(0.5, 0, 0.5, 1)], FULL_BAND, { files: true }),
    at(0, 0, 1 / 3, 1),
    'the column is free',
  );
  const tree = at(0, 0, 0.25, 1);
  assert.deepEqual(placeNew([tree], FULL_BAND, { tree }), at(0.25, 0, 0.75, 1), 'beside a tree that is alone');
  const right = at(0.75, 0, 0.25, 0.5);
  assert.deepEqual(placeNew([right], FULL_BAND, { tree: right }), at(0, 0, 0.75, 1), 'or at its left');
  // No room: on top, each a little further, inside the area, and none exactly over another.
  const windows = [all];
  for (let i = 0; i < 12; i++) {
    const place = placeNew(windows, { y: 0.1, height: 0.9 }, { files: i % 3 === 0 });
    assert.ok(place.x >= 0 && place.y >= 0.1 && place.x + place.width <= 1.0001 && place.y + place.height <= 1.0001);
    assert.ok(!windows.some((w) => w.x === place.x && w.y === place.y), `window ${i} hides no title`);
    windows.push(place);
  }
});
