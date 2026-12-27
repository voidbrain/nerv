// F-130-T01: the workspace theme tokens equal the dashboard's palette (F-047) until F-130-T13 retires the old page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCENTS, DEFAULT_THEME, palette, themeChoice, tokenStyle, type Accent } from '../src/dashboard-theme.ts';
import { PROJECT_COLOURS } from '../src/workshop-cards.ts';

const src = readFileSync('web/public/dashboard/dashboard.js', 'utf8');
const block = /\/\* palette:start[\s\S]*?\*\/([\s\S]*?)\/\* palette:end \*\//.exec(src)![1]!;
const old = new Function(`${block}\nreturn {palette,ACCENTS};`)() as {
  palette: (t: string, m: string, a: string) => Record<string, string>;
  ACCENTS: Record<string, unknown>;
};

test('F-130-T01: every Theme · Mode · Accent gives the same tokens as dashboard.js', () => {
  assert.deepEqual(ACCENTS, old.ACCENTS);
  for (const theme of ['eva', 'simple'] as const)
    for (const mode of ['dark', 'light'] as const)
      for (const accent of Object.keys(ACCENTS) as Accent[])
        assert.deepEqual(
          palette({ theme, mode, accent }),
          old.palette(theme, mode, accent),
          `${theme}·${mode}·${accent}`,
        );
});

test('F-130-T01: plain is the default and EVA optional; a stored choice is checked part by part', () => {
  assert.equal(DEFAULT_THEME.theme, 'simple');
  assert.deepEqual(themeChoice(null), DEFAULT_THEME);
  assert.deepEqual(themeChoice({ theme: 'eva', mode: 'light', accent: 'violet' }), {
    theme: 'eva',
    mode: 'light',
    accent: 'violet',
  });
  assert.deepEqual(themeChoice({ theme: 'neon', mode: 'dim', accent: 'toString' }), DEFAULT_THEME);
  // F-178-T05 changed the default on purpose: a new device starts on Auto, which follows its light or dark setting.
  assert.equal(DEFAULT_THEME.mode, 'auto');
  assert.equal(themeChoice({ mode: 'auto' }).mode, 'auto');
  const tokens = tokenStyle({ ...DEFAULT_THEME, mode: 'dark' });
  assert.equal(tokens['--bg'], '#0b0c10');
  assert.ok(Object.keys(tokens).every((k) => k.startsWith('--')));
});

/** True when a token is a grey: every hex or rgba colour in it has equal red, green and blue. */
function grey(value: string): boolean {
  if (value === 'transparent') return true;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const h = hex[1]!.length === 3 ? [...hex[1]!].map((d) => d + d).join('') : hex[1]!;
    return h.slice(0, 2) === h.slice(2, 4) && h.slice(2, 4) === h.slice(4, 6);
  }
  const rgba = /^rgba\((\d+),(\d+),(\d+),[.\d]+\)$/.exec(value);
  return !!rgba && rgba[1] === rgba[2] && rgba[2] === rgba[3];
}

test('F-194-T01: Mono is a colour beside the accents; every token is a grey in Simple and EVA, dark and light', () => {
  assert.ok(Object.hasOwn(ACCENTS, 'mono'));
  assert.deepEqual(themeChoice({ theme: 'eva', mode: 'dark', accent: 'mono' }), {
    theme: 'eva',
    mode: 'dark',
    accent: 'mono',
  });
  const map = readFileSync('web/src/styles.css', 'utf8');
  for (const theme of ['simple', 'eva'] as const)
    for (const mode of ['dark', 'light'] as const) {
      const tokens = tokenStyle({ theme, mode, accent: 'mono' });
      const coloured = Object.entries(tokens).filter(([, v]) => !grey(v));
      assert.deepEqual(coloured, [], `${theme}·${mode}·mono has only greys`);
      // B-299-T02: Bricks' parts read these through the map in styles.css, so they are the same greys.
      for (const k of ['ok', 'warn', 'danger', 'info', 'accent', 'series-blue']) {
        const own = new RegExp(`^  --bx-${k}: var\\((--[\\w-]+)\\);`, 'm').exec(map)?.[1] ?? '';
        assert.ok(tokens[own], `${theme}·${mode}·mono sets ${own || 'nothing'} for --bx-${k}`);
      }
    }
});

/** CIELAB of a hex colour (sRGB, D65). */
function lab(value: string): [number, number, number] {
  const h = value.length === 4 ? [...value.slice(1)].map((d) => d + d).join('') : value.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [x, y, z] = [
    (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047,
    0.2126 * r + 0.7152 * g + 0.0722 * b,
    (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883,
  ].map(f) as [number, number, number];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/**
 * B-308: the smallest CIE76 colour difference (ΔE*ab) two projects' colours may have. 5 is the most nine greys allow
 * in Mono, where every one must still reach AA on its surfaces; the colour palettes keep at least 11.
 */
const MIN_PROJECT_DELTA_E = 5;

test('B-308: the nine projects resolve to nine distinct colours in every theme, mode and accent; nine greys in Mono', () => {
  const tokens = Object.values(PROJECT_COLOURS).map((p) => p.token);
  assert.equal(new Set(tokens).size, 9);
  const close: string[] = [];
  for (const theme of ['simple', 'eva'] as const)
    for (const mode of ['dark', 'light'] as const)
      for (const accent of Object.keys(ACCENTS) as Accent[]) {
        const style = tokenStyle({ theme, mode, accent });
        for (const [i, a] of tokens.entries())
          for (const b of tokens.slice(i + 1)) {
            const [p, q] = [lab(style[a]!), lab(style[b]!)];
            const delta = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
            if (delta < MIN_PROJECT_DELTA_E)
              close.push(`${theme}·${mode}·${accent}: ${a} ${style[a]} and ${b} ${style[b]} ΔE ${delta.toFixed(1)}`);
          }
      }
  assert.deepEqual(close, []);
});

test('F-216-T04: code on a changed line, and on a changed word of it, is readable in every theme, mode and accent', () => {
  const css = readFileSync('web/src/styles.css', 'utf8');
  const mixes = [...css.matchAll(/--bx-code-(\w+): color-mix\(in srgb, var\((--\w+)\) (\d+)%, (\S+)\);/g)];
  const inks = mixes.filter((m) => m[4] === 'var(--text)').map((m) => [m[2]!, Number(m[3]) / 100] as const);
  const tints = mixes.filter((m) => m[4] === 'transparent').map((m) => [m[2]!, Number(m[3]) / 100] as const);
  assert.deepEqual([inks.length, tints.length], [5, 2]);
  const rgb = (value: string) => {
    const h = value.length === 4 ? [...value.slice(1)].map((d) => d + d).join('') : value.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  };
  const mix = (a: number[], b: number[], part: number) => a.map((v, i) => v * part + b[i]! * (1 - part));
  const light = (c: number[]) => {
    const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
  };
  const faint: string[] = [];
  for (const theme of ['simple', 'eva'] as const)
    for (const mode of ['dark', 'light'] as const)
      for (const accent of Object.keys(ACCENTS) as Accent[]) {
        const style = tokenStyle({ theme, mode, accent });
        const text = rgb(style['--text']!);
        for (const [tint, part] of tints) {
          // Bricks tints the line at half the strength, and the changed word on top of it.
          const line = mix(rgb(style[tint]!), rgb(style['--panel2']!), part / 2);
          for (const box of [line, mix(rgb(style[tint]!), line, part)])
            for (const [ink, own] of [['--text', 1] as const, ...inks]) {
              const [a, b] = [light(mix(rgb(style[ink]!), text, own)), light(box)];
              const ratio = Math.max(a, b) / Math.min(a, b);
              if (ratio < 4.5) faint.push(`${theme}·${mode}·${accent}: ${ink} on ${tint} ${ratio.toFixed(2)}`);
            }
        }
      }
  assert.deepEqual(faint, []);
});
