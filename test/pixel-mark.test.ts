// F-130-T07, F-130-T31: the pixel marks of the crew and the EVA units are the old page's, cell for cell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pixelMark, type MarkKey } from '../src/pixel-mark.ts';

const KEYS: MarkKey[] = [
  'aoba',
  'naoko',
  'gendo',
  'misato',
  'magi',
  'penpen',
  'ritsuko',
  'eva-00',
  'eva-01',
  'eva-02',
  'eva-03',
];

test("pixel marks: the old page's own drawing code gives the same cells", () => {
  // Join: that code runs on a canvas that writes down its cells (the background, one large rectangle, left out).
  const old = readFileSync(new URL('../web/public/dashboard/dashboard.js', import.meta.url), 'utf8');
  const part = (from: string, to: string) =>
    old.slice(old.indexOf(from), old.indexOf(to, old.indexOf(from)) + to.length);
  const drawn: { alpha: number; at: string }[] = [];
  const context = {
    globalAlpha: 1,
    fillRect(x: number, y: number, w: number) {
      if (w < 3) drawn.push({ alpha: this.globalAlpha, at: `${x},${y},${w}` });
    },
    strokeRect() {},
  };
  const document = { createElement: () => ({ getContext: () => context, toDataURL: () => '' }) };
  const placeholder = new Function(
    'document',
    `${part('const ASSETS = {', '\n};')}\n${part('const GLYPHS = {', '};')}\nconst placeholders = {};\n${part('function placeholder(key) {', '\n}')}\nreturn placeholder;`,
  )(document) as (key: string) => string;
  const cells = (path: string) => [...path.matchAll(/M(\d+) (\d+)h(\d)/g)].map((m) => `${m[1]},${m[2]},${m[3]}`);
  const at = (some: typeof drawn) => some.map((c) => c.at);
  for (const key of KEYS) {
    drawn.length = 0;
    context.globalAlpha = 1;
    placeholder(key);
    const mark = pixelMark(key);
    assert.deepEqual(cells(mark.pattern), at(drawn.filter((c) => c.alpha < 1)), key);
    assert.deepEqual(cells(mark.glyph), at(drawn.filter((c) => c.alpha === 1)), key);
    assert.ok(cells(mark.glyph).length > 5);
    assert.ok(old.includes(`file:"${mark.picture.replace('dashboard/', '')}"`), 'the same picture file');
  }
});
