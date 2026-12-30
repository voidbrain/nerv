// F-173-T26: a project that draws with Bricks' parts loads their styles and sets a theme. Hobo did neither: its buttons
// had no colour and no space, and no check said so. Called by check-conventions.mjs.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

const LIBRARY = '@voidbrain/bricks';
const PARTS =
  /\bfrom\s*(['"])@voidbrain\/bricks\/components\1|\bimport\s*\(?\s*(['"])@voidbrain\/bricks\/components\2/;
const STYLES = /@voidbrain\/bricks\/[^'"\s]*\b(?:tokens|bricks)(?:\.css)?(?=['"\s)])/;
// a selector ([data-bx-theme=…]) only reads the theme
const THEME = /(?<!\[)\bdata-bx-theme\b|\bdataset\.bxTheme\s*=(?!=)|\bapplyThemeChoice\s*\(/;
const isTest = (path) =>
  /\.(?:spec|test)\.\w+$|(?:^|\/)(?:e2e|testing|test-[^/]*)(?:\/|$)/.test(path);

/** The text without its comments; an address or a glob in a string stays. */
const said = (path, text) =>
  path.endsWith('.html')
    ? text
        .split('<!--')
        .map((part, i) => (i ? part.split('-->').slice(1).join('-->') : part))
        .join('')
    : text.replace(
        /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(?<!:)\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        (_, string) => string ?? '',
      );
const json = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
};

/** `sources`: [[path, text]] of the app's code, pages and styles; `dirs`: its source folders. */
export function libraryStyles(root, sources, dirs) {
  const own = ['package.json', 'projects/bricks/package.json'];
  if (own.some((f) => json(join(root, f)).name === LIBRARY)) return [];
  const app = sources
    .filter(([path]) => !isTest(path))
    .map(([path, text]) => [path, said(path, text)]);
  const user = app.find(([path, text]) => path.endsWith('.ts') && PARTS.test(text));
  if (!user) return [];
  // the build's settings and the pages beside or above the sources, and the project's own scripts
  const above = new Set(['.']);
  for (const dir of dirs)
    for (let d = posix.normalize(dir); d !== '.' && d !== '/'; d = posix.dirname(d)) above.add(d);
  const beside = [...above].flatMap((d) =>
    ['angular.json', 'project.json', 'index.html', 'public/index.html'].map((f) =>
      posix.join(d, f),
    ),
  );
  const scripts = existsSync(join(root, 'scripts'))
    ? readdirSync(join(root, 'scripts'))
        .filter((f) => /\.[cm]?[jt]s$/.test(f))
        .map((f) => `scripts/${f}`)
    : [];
  const more = [...beside, ...scripts]
    .filter((f) => !isTest(f) && existsSync(join(root, f)))
    .map((f) => [f, said(f, readFileSync(join(root, f), 'utf8'))]);
  const all = [...app, ...more];
  const at = `${user[0]}:${user[1].slice(0, user[1].search(PARTS)).split('\n').length}: uses Bricks' parts, but `;
  return [
    ...(all.some(([, text]) => STYLES.test(text))
      ? []
      : [
          `${at}nothing loads their styles: load ${LIBRARY}/styles/tokens.css, or all of them with bricks.css, in angular.json or a stylesheet`,
        ]),
    ...(all.some(([path, text]) => !/\.s?css$/.test(path) && THEME.test(text))
      ? []
      : [
          `${at}no theme is set: put data-bx-theme on <html> or <body> in the page, or call applyThemeChoice`,
        ]),
  ];
}
