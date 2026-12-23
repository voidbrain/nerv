// B-583: NERV's first design (navy, seafoam, salmon, Arial) is gone; none of its values comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { DEFAULT_THEME, palette } from '../src/dashboard-theme.ts';

const OLD = /#(?:101c25|172630|30424c|edf0e8|a9b8bc|a3d7bc|10251d|ffb5a5)\b|\b(?:Arial|Helvetica|Georgia)\b/i;
const OLD_NAMES = /var\(--(?:line|ink|error)[,)]|--(?:line|ink|error):/;
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'web'], { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(?:css|html|js|mjs|ts|svg|webmanifest)$/.test(f));
const dark = palette({ ...DEFAULT_THEME, mode: 'dark' }).bg!;
const light = palette({ ...DEFAULT_THEME, mode: 'light' }).bg!;

test('B-583: no page, script, picture or manifest names a colour, font or token of the old design', () => {
  assert.ok(files.length > 50, 'the web files are read');
  const found = files.filter((f) => {
    const text = readFileSync(f, 'utf8');
    return OLD.test(text) || OLD_NAMES.test(text);
  });
  assert.deepEqual(found, []);
});

test('B-583: before any script runs the page has the default theme background of a dark or a light device', () => {
  const css = readFileSync('web/src/styles.css', 'utf8');
  assert.equal(/--bg:(#[0-9a-f]{6})/.exec(css)?.[1], dark);
  assert.equal(/prefers-color-scheme:light\)\{:root\{--bg:(#[0-9a-f]{6})/.exec(css)?.[1], light);
});

test('B-583: the app icons stand on the default background', () => {
  for (const name of ['icon-192', 'icon-512', 'icon-maskable-512', 'apple-touch-icon']) {
    const png = readFileSync(`web/public/icons/${name}.png`);
    const data: Buffer[] = [];
    for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12)
      if (png.toString('latin1', at + 4, at + 8) === 'IDAT')
        data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    // The first pixel has no neighbour, so every PNG row filter leaves it as it is.
    assert.equal('#' + inflateSync(Buffer.concat(data)).subarray(1, 4).toString('hex'), dark, name);
  }
});
