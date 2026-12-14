// B-299-T02: one Bricks token map, in web/src/styles.css on the page root (Bricks' data-bx-host), for every theme, mode
// and accent. A component never copies it: a semantic --bx- token set outside styles.css fails, and so does a component
// token set to the value it already resolves to from the map. Every colour token Bricks' base theme defines is mapped,
// so a token a new Bricks release adds is caught here. Reads the installed Bricks package; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BRICKS = 'node_modules/@voidbrain/bricks/styles';
const norm = (v: string) => v.replace(/\s+/g, '');
const decls = (css: string) =>
  [...css.matchAll(/--bx-([a-z0-9-]+)\s*:\s*([^;}\n]+)/g)].map((m) => [m[1]!, m[2]!.trim()]);

/** The shared map: the semantic tokens set on [data-bx-host] in styles.css. */
function sharedMap(): Map<string, string> {
  const css = readFileSync('web/src/styles.css', 'utf8');
  const rule = /^\[data-bx-host\]\{([^}]*)\}/m.exec(css);
  assert.ok(rule, 'styles.css sets the Bricks token map on [data-bx-host]');
  return new Map(decls(rule[1]!) as [string, string][]);
}

/** What each Bricks component token resolves to under the map (Bricks declares them on [data-bx-host] too). */
function resolved(map: Map<string, string>): Map<string, string> {
  const out = new Map(map);
  for (const [k, v] of decls(readFileSync(join(BRICKS, 'tokens.css'), 'utf8'))) {
    const ref = /^var\(--bx-([a-z0-9-]+)\)$/.exec(v)?.[1];
    if (!out.has(k)) out.set(k, ref && map.has(ref) ? map.get(ref)! : v);
  }
  return out;
}

function webSources(dir = 'web/src'): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e): [string, string][] => {
    const path = join(dir, e.name).replaceAll('\\', '/');
    if (e.isDirectory()) return webSources(path);
    return e.name.endsWith('.ts') ? [[path, readFileSync(path, 'utf8')]] : [];
  });
}

/** A component's token assignments that copy the shared map, with what to do instead. */
function copies(files: [string, string][], map: Map<string, string>): string[] {
  const shared = resolved(map);
  const found: string[] = [];
  for (const [file, text] of files)
    for (const [k, v] of decls(text)) {
      if (map.has(k)) found.push(`${file} sets --bx-${k}: the map in web/src/styles.css sets it once`);
      else if (shared.has(k) && norm(shared.get(k)!) === norm(v))
        found.push(`${file} sets --bx-${k}: ${v}, which it already is under the map`);
    }
  return found;
}

test('B-299-T02: a copy of the map fails; a deliberate component value passes', () => {
  const map = new Map([
    ['text', 'var(--text)'],
    ['surface-sunken', 'var(--bg)'],
  ]);
  assert.deepEqual(copies([['web/src/a.ts', '.x { --bx-text: var(--text); }']], map), [
    'web/src/a.ts sets --bx-text: the map in web/src/styles.css sets it once',
  ]);
  assert.deepEqual(copies([['web/src/b.ts', '.x { --bx-control-bg: var(--bg); }']], map), [
    'web/src/b.ts sets --bx-control-bg: var(--bg), which it already is under the map',
  ]);
  assert.deepEqual(copies([['web/src/c.ts', '.x { --bx-control-bg: var(--panel2); }']], map), []);
});

test('B-299-T02: no component in web/src copies the Bricks token map', () => {
  assert.deepEqual(copies(webSources(), sharedMap()), []);
});

test("B-299-T02: every colour token of Bricks' base theme is in the map", () => {
  const map = sharedMap();
  const base = readFileSync(join(BRICKS, 'themes/base.css'), 'utf8');
  const colours = new Set(
    decls(base)
      .map(([k]) => k)
      .filter((k) => !/^(font|radius|hue)/.test(k)),
  );
  assert.deepEqual(
    [...colours].filter((k) => !map.has(k)),
    [],
    'map the new Bricks token in web/src/styles.css',
  );
});
