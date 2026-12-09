// F-130-T12: the header chrome's clock, build number and CRT bands, the same as the old dashboard. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildButton, clockLine, copyWord, crtBandPass, crtMoving, crtNoiseCount } from '../src/header-chrome.ts';

test('the build button: the version, the short commit to copy, and no button without a version', () => {
  assert.deepEqual(buildButton({ version: '0.1.0', commit: 'abcdef1234', shortCommit: 'abcdef1' }, 'en'), {
    text: 'v0.1.0',
    title: 'Commit abcdef1 · click to copy',
    label: 'v0.1.0, Commit abcdef1 · click to copy',
    copy: 'abcdef1',
  });
  assert.deepEqual(buildButton({ version: '0.1.0', commit: null, shortCommit: null }, 'it'), {
    text: 'v0.1.0',
    title: 'Non è un checkout git: nessun commit da copiare',
    label: 'v0.1.0, Non è un checkout git: nessun commit da copiare',
    copy: '',
  });
  assert.equal(buildButton({ version: '0.1.0', commit: 'abc' }, 'en')?.copy, 'abc');
  assert.equal(buildButton(null, 'en'), null);
  assert.equal(buildButton({ version: '' }, 'en'), null);
  assert.deepEqual([copyWord(true, 'en'), copyWord(false, 'it')], ['copied', 'copia non riuscita']);
});

test('the clock: the time to the second, the short day with the time zone, the full day on hover', () => {
  const now = new Date('2026-12-09T08:05:03Z');
  const line = clockLine(now, 'en', 'Europe/Rome');
  assert.equal(line.time, now.toTimeString().slice(0, 8));
  assert.equal(line.day, '9 Dec · Europe/Rome');
  assert.match(line.full, /Wednesday, 9 December 2026/);
  assert.match(clockLine(now, 'it', 'Europe/Rome').full, /mercoledì 9 dicembre 2026/i);
});

test('CRT bands: a pass runs from above the screen to below it (band 0) or the reverse (band 1)', () => {
  const steady = () => 0.5;
  const down = crtBandPass(0, steady);
  assert.equal(down.frames[0].transform, 'translateY(-3vh)');
  assert.equal(down.frames.at(-1)?.transform, 'translateY(103vh)');
  assert.equal(down.frames[0].offset, 0);
  assert.equal(down.frames.at(-1)?.offset, 1);
  assert.ok(down.frames.every((f, i, all) => i === 0 || f.offset >= all[i - 1].offset));
  assert.equal(down.duration, 4500 + 1750);
  const up = crtBandPass(1, steady);
  assert.equal(up.frames[0].transform, 'translateY(103vh)');
  assert.equal(up.wait, 7000 + 3500);
  const extra = crtBandPass(0, () => 0.1);
  assert.equal(extra.frames.length, 6, 'a repeated and a back-step stop');
});

test('CRT noise is sparse, and the bands move only with CRT on in Eva, motion allowed and the page shown', () => {
  assert.equal(crtNoiseCount(1000, 800), 360);
  assert.equal(crtNoiseCount(4000, 4000), 1800);
  const on = { crt: true, eva: true, reducedMotion: false, hidden: false };
  assert.equal(crtMoving(on), true);
  assert.equal(crtMoving({ ...on, crt: false }), false);
  assert.equal(crtMoving({ ...on, eva: false }), false);
  assert.equal(crtMoving({ ...on, reducedMotion: true }), false);
  assert.equal(crtMoving({ ...on, hidden: true }), false);
});
