import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatPictures, PICTURE_DAYS } from '../src/chat-pictures.ts';
import { readConfig } from '../src/config.ts';
import { startPictureSweep } from '../src/nightly-store.ts';
import { cleanPicture } from '../src/picture-clean.ts';
import { jpegTurn, MAX_PICTURE_BYTES } from '../src/picture-limits.ts';
import { drawnJpeg, drawnPng, drawnWebp, exif, HIDDEN } from './fixtures/drawn-pictures.ts';

/**
 * How a picture given to Misato is kept: without its hidden data, for the owner's user alone and for a few days. The
 * pictures are drawn here, with invented hidden words.
 */
const DAY = 86_400_000;
function folder(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-pictures-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

for (const [name, plain, full] of [
  ['PNG', drawnPng(), drawnPng(320, 200, true)],
  ['JPEG', drawnJpeg(), drawnJpeg(true, 6)],
  ['WebP', drawnWebp(), drawnWebp(true)],
] as const)
  test(`a ${name} is stored without its place, comment, thumbnail, profile and tail`, (t) => {
    const home = folder(t);
    for (const word of HIDDEN.filter((w) => name !== 'WebP' || w !== 'INVENTED-THUMBNAIL'))
      assert.ok(full.includes(word), `the test's own picture holds ${word}`);
    const pictures = new ChatPictures(home);
    const kept = pictures.keep(full);
    assert.ok('id' in kept);
    const stored = readFileSync(join(home, 'chat-pictures', kept.id));
    for (const word of HIDDEN) assert.ok(!stored.includes(word), `${word} is not on the disk`);
    assert.ok(!stored.includes('INVENTED'));
    // What draws it is there byte for byte; the longer WebP keeps its first part, with no mark for what is gone.
    if (name === 'WebP') {
      assert.equal(stored.readUInt8(20), 0);
      assert.ok(stored.includes(plain.subarray(12)));
      assert.equal(stored.readUInt32LE(4), stored.length - 8);
    } else assert.deepEqual(stored, plain);
    assert.deepEqual(pictures.read(kept.id)?.bytes, stored);
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(home, 'chat-pictures', kept.id)).mode & 0o777, 0o600);
      assert.equal(statSync(join(home, 'chat-pictures')).mode & 0o777, 0o700);
    }
    assert.deepEqual(cleanPicture(stored), stored, 'nothing more to take away');
  });

test('what is not a whole picture is refused and nothing is written', (t) => {
  const home = folder(t);
  const pictures = new ChatPictures(home);
  for (const [file, why] of [
    [Buffer.from('%PDF-1.7 invented'), 'type'],
    [Buffer.from('GIF89a invented'), 'type'],
    [Buffer.alloc(0), 'type'],
    [drawnPng().subarray(0, 120), 'type'],
    [drawnJpeg().subarray(0, 100), 'type'],
    [drawnWebp().subarray(0, 22), 'type'],
    [drawnPng(4000, 2600), 'size'],
    [Buffer.concat([drawnPng(), Buffer.alloc(MAX_PICTURE_BYTES)]), 'size'],
  ] as const)
    assert.deepEqual(pictures.keep(file), { refused: why });
  assert.deepEqual(readdirSync(home), []);
});

test('an ID never leads outside the folder', (t) => {
  const pictures = new ChatPictures(folder(t));
  for (const id of ['../config.json', '..', '', 'a'.repeat(36), '00000000-0000-4000-8000-000000000000'])
    assert.equal(pictures.read(id), undefined);
});

test('a picture goes after seven days, or after the days the owner set', async (t) => {
  const home = folder(t);
  const pictures = new ChatPictures(home);
  const keep = (daysAgo: number) => {
    const kept = pictures.keep(drawnPng());
    assert.ok('id' in kept);
    const then = new Date(Date.now() - daysAgo * DAY);
    utimesSync(join(home, 'chat-pictures', kept.id), then, then);
    return kept.id;
  };
  assert.equal(PICTURE_DAYS, 7);
  const [old, young] = [keep(7.1), keep(6.9)];
  // As the service starts it: at once and then again and again, whatever the night's other work does.
  const stop = startPictureSweep(home, () => ({}));
  assert.equal(pictures.read(old), undefined);
  assert.ok(pictures.read(young));
  stop();
  const next = startPictureSweep(home, () => ({ chatPictureDays: 2 }), 5);
  assert.equal(pictures.read(young), undefined, 'the owner keeps them for two days');
  const later = keep(3);
  for (let i = 0; i < 200 && pictures.read(later); i++) await new Promise((done) => setTimeout(done, 10));
  assert.equal(pictures.read(later), undefined, 'the sweep goes on by itself');
  next();
});

test('the days are a setting of config.json, from 1 to 365', async (t) => {
  const { writeFileSync } = await import('node:fs');
  const home = folder(t);
  const set = (chatPictureDays: unknown) =>
    writeFileSync(join(home, 'config.json'), JSON.stringify({ chatPictureDays }));
  set(30);
  assert.equal(readConfig(home).chatPictureDays, 30);
  for (const wrong of [0, 1.5, 366, '7', null]) {
    set(wrong);
    assert.throws(() => readConfig(home), /chatPictureDays/);
  }
});

test('the turn of a phone photo is read from its hidden data, which the page then leaves out', () => {
  for (let turn = 1; turn <= 8; turn++) assert.equal(jpegTurn(drawnJpeg(true, turn)), turn);
  assert.equal(jpegTurn(drawnJpeg()), 1);
  assert.equal(jpegTurn(drawnPng()), 1);
  assert.equal(jpegTurn(drawnJpeg(true, 6).subarray(0, 30)), 1);
  assert.equal(jpegTurn(new Uint8Array()), 1);
  assert.equal(exif(3).readUInt16LE(24), 3);
});
