#!/usr/bin/env node
// @ts-check
// F-245-T04 (owner 2026-12-29: "don't duplicate things, use bricks, don't repeat", for any part and not a list of known
// ones): what each web component builds by hand instead of taking it from 🧱 Bricks. It refuses by default: a new file
// has none, and an old one never more than tools/ui-own.json counts. The counts only go down.
//   node tools/ui-own.mjs          what is over the counts, or under them (exit 1)
//   node tools/ui-own.mjs --new    only what is over them: npm run build starts with it
//   node tools/ui-own.mjs --write  takes lower counts over; it never raises one
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const LIST = 'tools/ui-own.json';
/** What only arranges or says text. Every other element is a part, and parts come from Bricks. */
const PLAIN = new Set(
  'a abbr b bdi br cite code dd div dl dt em h1 h2 h3 h4 h5 h6 i kbd label li main mark ol p pre q s samp section small span strong sub sup time u ul var wbr ng-container ng-content ng-template'.split(' '),
);
/** A declaration that gives a look: the theme's and Bricks' work, not a page's. */
const LOOK =
  /^(?:background(?:-color|-image)?|border(?:-(?:block|inline)(?:-(?:start|end))?|-top|-right|-bottom|-left)?(?:-(?:color|style|width|radius))?|border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius|box-shadow|text-shadow|filter|backdrop-filter|font-family)$/;
/** Values that take a look away or hand it on. */
const NONE = /^(?:0|none|transparent|inherit|unset|initial|revert)$/;

/** @typedef {{ parts: number, looks: number }} Own */
/** @param {string} text A component's source. @returns {{ css: string, html: string }} */
export function split(text) {
  const all = (/** @type {RegExp} */ re) => [...text.matchAll(re)].map((m) => m[1]).join('\n');
  return {
    css: all(/styles: \[?\s*`((?:[^`\\]|\\.)*)`/g).replace(/\/\*[\s\S]*?\*\//g, ''),
    html: all(/template: `((?:[^`\\]|\\.)*)`/g).replace(/<!--[\s\S]*?-->/g, ''),
  };
}

/** @param {string} css @returns {string[][]} Each style rule's declarations. */
const rules = (css) =>
  [...css.matchAll(/\{([^{}]*)\}/g)].map(([, body]) =>
    (body ?? '')
      .split(';')
      .map((l) => l.trim().replace(/\s+/g, ' '))
      .filter(Boolean),
  );

/** What a global style file's text starts with, once `components` wrapped it as a source. */
const GLOBAL = '/*global*/';

/**
 * The rules of a global style file for a plain element, such as `nav{margin-top:65px}`: they bend every Bricks part that
 * has one inside, on every page. Inside a component they reach only its own elements.
 * @param {string} css
 */
const bare = (css) =>
  [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap(([, sel = '']) =>
    sel.split(',').filter((one) => /^[a-z][a-z0-9]*(?::[a-z-]+)*$/.test(one.trim()) && one.trim() !== 'body'),
  ).length;

/** @param {string} text @returns {Own} */
export function own(text) {
  const { css, html } = split(text);
  const tags = [...html.matchAll(/<([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[\s/>])/g)].map((m) => m[1] ?? '');
  const looks = rules(css)
    .flat()
    .filter((line) => {
      const [name = '', value = ''] = line.split(/:\s*/, 2);
      return LOOK.test(name) && !NONE.test(value);
    });
  const parts = tags.filter((t) => !PLAIN.has(t) && !t.includes('-')).length;
  return { parts: parts + (text.startsWith(GLOBAL) ? bare(css) : 0), looks: looks.length };
}

/**
 * What stands in more than one component: a style rule of three lines or more, whatever their order, and a run of five
 * elements with the same tags and classes.
 * @param {ReadonlyMap<string, string>} files @returns {Map<string, string[]>}
 */
export function copies(files) {
  /** @type {Map<string, Set<string>>} */
  const at = new Map();
  for (const [name, text] of files) {
    const { css, html } = split(text);
    const seen = rules(css)
      .filter((r) => r.length >= 3)
      .map((r) => 'style ' + r.toSorted().join('; '));
    const tags = [...html.matchAll(/<([a-z][\w-]*)((?:[^<>"]|"[^"]*")*)>/g)].map(
      ([, tag, rest = '']) => tag + (/\sclass="([^"]*)"/.exec(rest)?.[1] ?? '').split(/\s+/).filter(Boolean).map((c) => '.' + c).join(''),
    );
    for (let i = 0; i + 5 <= tags.length; i++) {
      const run = tags.slice(i, i + 5);
      if (new Set(run).size >= 3) seen.push('layout ' + run.join(' > '));
    }
    for (const s of seen) at.set(s, (at.get(s) ?? new Set()).add(name));
  }
  return new Map([...at].filter(([, names]) => names.size > 1).map(([s, names]) => [s, [...names].sort()]));
}

/** @returns {Map<string, string>} */
export function components(root = 'web/src') {
  return new Map(
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') || f.endsWith('.css'))
      .sort()
      .map((f) => {
        const text = readFileSync(join(root, f), 'utf8');
        return [f.replaceAll('\\', '/'), f.endsWith('.css') ? `${GLOBAL}styles: \`${text.replace(/[`\\]/g, ' ')}\`` : text];
      }),
  );
}

/** @typedef {{ files: Record<string, Own>, copies: Record<string, number> }} List */
/** @param {ReadonlyMap<string, string>} files @returns {List} */
export function read(files) {
  const each = [...files].map(([f, text]) => /** @type {const} */ ([f, own(text)])).filter(([, o]) => o.parts || o.looks);
  const twice = [...copies(files)].map(([s, names]) => /** @type {const} */ ([s, names.length]));
  return { files: Object.fromEntries(each), copies: Object.fromEntries(twice.sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/** @param {List} now @param {List} known @returns {{ over: string[], under: string[] }} */
export function compare(now, known) {
  const over = [];
  const under = [];
  for (const f of new Set([...Object.keys(now.files), ...Object.keys(known.files)]))
    for (const kind of /** @type {const} */ (['parts', 'looks'])) {
      const [n, k] = [now.files[f]?.[kind] ?? 0, known.files[f]?.[kind] ?? 0];
      if (n > k) over.push(`${f}: ${n} ${kind === 'parts' ? 'hand-built parts' : 'looks of its own'}, ${k} allowed`);
      if (n < k) under.push(`${f}: ${kind} ${k} -> ${n}`);
    }
  for (const c of new Set([...Object.keys(now.copies), ...Object.keys(known.copies)])) {
    const [n, k] = [now.copies[c] ?? 1, known.copies[c] ?? 1];
    if (n > k) over.push(`in ${n} components, ${k} allowed: ${c}`);
    if (n < k) under.push(`copy ${k} -> ${n}: ${c.slice(0, 80)}`);
  }
  return { over, under };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = components();
  const now = read(files);
  const known = existsSync(LIST) ? /** @type {List} */ (JSON.parse(readFileSync(LIST, 'utf8'))) : now;
  const { over, under: less } = compare(now, known);
  const under = process.argv.includes('--new') ? [] : less;
  if (over.length) {
    const where = copies(files);
    console.error('Built by hand: take it from Bricks, or add it to Bricks first (its catalogue: STYLE-GUIDE.md there).');
    for (const o of over) console.error(`- ${o}${[...where].find(([s]) => o.endsWith(s))?.[1].map((n) => ` ${n}`) ?? ''}`);
  }
  if (process.argv.includes('--write') && !over.length) writeFileSync(LIST, JSON.stringify(now, null, 2) + '\n');
  else if (under.length) console.error(`${LIST} counts more than there is; run node tools/ui-own.mjs --write:\n- ${under.join('\n- ')}`);
  if (over.length || (under.length && !process.argv.includes('--write'))) process.exitCode = 1;
  else {
    const sum = Object.values(now.files).reduce((a, o) => ({ parts: a.parts + o.parts, looks: a.looks + o.looks }), { parts: 0, looks: 0 });
    console.log(`By hand in ${Object.keys(now.files).length} of ${files.size} files: ${sum.parts} parts, ${sum.looks} looks; ${Object.keys(now.copies).length} copied pieces. None more than before.`);
  }
}
