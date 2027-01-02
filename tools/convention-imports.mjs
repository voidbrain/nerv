// Two readings of check-conventions.mjs that need only a file's text: the type any, and imports of the framework.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

/** B-204: where the TypeScript parser finds the type any; the word in a string, a comment or a template's markup is none. */
export function anyTypes(ts, file, text) {
  if (file.endsWith('.html') || !/\bany\b/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) found.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Where a framework-free file imports the framework: any @angular package, but for the allowed names of its core. */
export const frameworkImports = (text, allowed) =>
  [...text.matchAll(/import\s+([^;]*?)\s+from '@angular\/([^']+)'/g)]
    .filter(
      ([, names, from]) =>
        from !== 'core' ||
        !/^\{[^}]*\}$/.test(names) ||
        names
          .slice(1, -1)
          .split(',')
          .some((n) => !allowed.includes(n.trim())),
    )
    .map((m) => m.index);

const BUILT = /^(Component|Directive|Injectable|Service|Pipe)$/;
/** Where a class the framework builds takes something in its constructor; a plain class beside it may (F-173-T27). */
function injectedByConstructor(ts, file, text) {
  if (!/constructor\s*\(\s*[^)\s]/.test(text) || file.endsWith('.html')) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const built = (node) =>
    (ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []).some(
      ({ expression: e }) =>
        ts.isCallExpression(e) && BUILT.test(e.expression.getText().split('.').pop()),
    );
  const visit = (node) => {
    if (ts.isClassLike(node) && built(node))
      for (const m of node.members)
        if (ts.isConstructorDeclaration(m) && m.parameters.length) found.push(m.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
/** A config without its comments; a // or /* in a string (a glob, an address) stays. */
const uncommented = (config) =>
  config.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text ?? '');
/** A config that names JavaScript files alone, and that no other config takes over: no place there to write a type. */
function javascriptOnly(path, configs) {
  const list = (key) =>
    new RegExp(`"${key}":\\s*\\[([^\\]]*)\\]`).exec(configs[path])?.[1].match(/"[^"]+"/g) ?? [];
  const files = [...list('include'), ...list('files')];
  const taken = Object.entries(configs).some(([other, config]) =>
    [...(/"extends":\s*("[^"]*"|\[[^\]]*\])/.exec(config)?.[1] ?? '').matchAll(/"([^"]+)"/g)]
      .map(([, to]) => posix.join(posix.dirname(other), to))
      .some((to) => to === path || `${to}.json` === path),
  );
  return !taken && files.length > 0 && files.every((f) => /\.[mc]?jsx?"$/.test(f));
}
const tsconfigs = (root, dir) =>
  (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [])
    .filter((f) => /^tsconfig.*\.json$/.test(f))
    .map((f) => (dir === '.' ? f : `${dir}/${f}`));
/** F-173-T23: strict types are on in the project's own tsconfig.json (TypeScript 6 has them on), no part switched off. */
export function looseTypes(root, typescriptMajor) {
  const out = [];
  const configs = Object.fromEntries(
    [...tsconfigs(root, '.'), ...tsconfigs(root, 'web')].map((f) => [
      f,
      uncommented(readFileSync(join(root, f), 'utf8')),
    ]),
  );
  for (const [f, config] of Object.entries(configs)) {
    if (
      typescriptMajor < 6 &&
      /^(web\/)?tsconfig\.json$/.test(f) &&
      !/"strict":\s*true/.test(config)
    )
      out.push(`${f}: "strict": true is needed`);
    for (const [, off] of config.matchAll(/"(strict\w*|noImplicitAny)":\s*false/g))
      if (off !== 'noImplicitAny' || !javascriptOnly(f, configs)) out.push(`${f}: ${off} is off`);
  }
  return out;
}

/** What only the shape of a file tells: each place with what is wrong there. */
export const shapes = (ts, file, text) => [
  ...anyTypes(ts, file, text).map((index) => [index, 'avoid any; use unknown']),
  ...injectedByConstructor(ts, file, text).map((index) => [
    index,
    'use inject() instead of constructor injection',
  ]),
];
