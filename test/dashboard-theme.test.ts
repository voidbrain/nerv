// F-130-T01: the workspace theme tokens equal the dashboard's palette (F-047) until F-130-T13 retires the old page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCENTS, DEFAULT_THEME, palette, themeChoice, tokenStyle, type Accent } from '../src/dashboard-theme.ts';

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
  for (const theme of ['simple', 'eva'] as const)
    for (const mode of ['dark', 'light'] as const) {
      const tokens = tokenStyle({ theme, mode, accent: 'mono' });
      const coloured = Object.entries(tokens).filter(([, v]) => !grey(v));
      assert.deepEqual(coloured, [], `${theme}·${mode}·mono has only greys`);
      for (const k of ['--bx-ok', '--bx-warn', '--bx-danger', '--bx-info', '--bx-accent', '--bx-series-blue'])
        assert.ok(tokens[k], `${theme}·${mode}·mono sets ${k} for the Bricks components`);
    }
  assert.equal(
    tokenStyle({ ...DEFAULT_THEME, mode: 'dark' })['--bx-ok'],
    undefined,
    'the other colours leave the Bricks tokens alone',
  );
});
