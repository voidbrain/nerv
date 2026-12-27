// B-299-T02 (owner 2026-12-10, "why this continues happening?"): Bricks' colours come from one map in
// web/src/styles.css. A component that kept its own copy, or a token the map misses, falls back to Bricks' light look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const BRICKS = 'node_modules/@voidbrain/bricks/styles/';
const MAP = 'web/src/styles.css';
/** The stylesheets of the whole page: the map with its exceptions, and the old Eva look (B-405). */
const GLOBAL = [MAP, 'web/src/eva-dashboard.css', 'web/src/eva-comms.css'];

const bare = (css: string) => css.replace(/\/\*[^]*?\*\//g, '');
/** Each `--bx-…: value` a text declares; a value may hold var() and color-mix(). */
const declared = (text: string) =>
  [...text.matchAll(/(?<![\w-])(--bx-[\w-]+)['"\]]*\s*:\s*([^;{}'"`]+)/g)].map((m) => [m[1]!, m[2]!.trim()] as const);
const COLOUR = /#[\da-f]{3,8}\b|rgba?\(|hsla?\(|color-mix\(|light-dark\(|\btransparent\b|\bcurrentcolor\b/i;

/** Bricks' semantic colours, and every token of a part that reads one, also through another. */
function colourTokens(): { semantic: Set<string>; all: Set<string> } {
  const base = bare(readFileSync(BRICKS + 'themes/base.css', 'utf8'));
  const semantic = new Set(declared(base).flatMap(([n, v]) => (COLOUR.test(v) || v.includes('--bx-hue') ? [n] : [])));
  const all = new Set([...semantic, '--bx-brand-bg', '--bx-brand-fg']);
  const parts = declared(bare(readFileSync(BRICKS + 'tokens.css', 'utf8')));
  for (let before = 0; before !== all.size;) {
    before = all.size;
    for (const [n, v] of parts)
      if (COLOUR.test(v) || [...v.matchAll(/var\((--bx-[\w-]+)/g)].some((m) => all.has(m[1]!))) all.add(n);
  }
  return { semantic, all };
}
const { semantic, all } = colourTokens();

/** The page's own colours: what the theme sets on the root (src/dashboard-theme.ts), so not a size. */
const OWN_COLOUR = /var\(--(?!bx-|control-font|rv-)[\w-]+/;

test('no component sets a Bricks colour: the one map in styles.css does', () => {
  const copies = readdirSync('web/src', { recursive: true, encoding: 'utf8' })
    .map((f) => 'web/src/' + f.replaceAll('\\', '/'))
    .filter((f) => /\.(ts|css|html)$/.test(f) && !GLOBAL.includes(f))
    .flatMap((f) =>
      declared(bare(readFileSync(f, 'utf8'))).flatMap(([n, v]) =>
        all.has(n) || COLOUR.test(v) || OWN_COLOUR.test(v) ? [`${f}: ${n}: ${v}`] : [],
      ),
    );
  assert.deepEqual(copies, [], `${copies.length} copies:\n${copies.join('\n')}`);
});

test('the map gives every colour of Bricks, from the theme of the page and never a colour of its own', () => {
  assert.ok(semantic.size >= 20, `Bricks' own list was read: ${semantic.size}`);
  const rule = /:root,\s*\[data-bx-host\][^{]*\{([^}]*)\}/.exec(bare(readFileSync(MAP, 'utf8')))?.[1] ?? '';
  const map = new Map(declared(rule));
  const missing = [...semantic].filter((n) => !map.has(n));
  assert.deepEqual(missing, [], 'a new colour of Bricks needs its line in the map');
  const own = [...map].filter(([, v]) => !v.includes('var(--') || /#[\da-f]{3,8}\b|rgba?\(|hsla?\(/i.test(v));
  assert.deepEqual(own, [], 'each reads the theme');
});
