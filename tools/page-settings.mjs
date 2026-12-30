// F-173-T48: the settings of tools/page-check.mjs (`pageCheck` in .harness.json), and the routes of the app they are compared
// with. Copied from the project harness `angular/tools/`.
import { posix } from 'node:path';

export const FAULTS = ['wider', 'cut', 'covered', 'colours', 'words', 'keyboard', 'view'];
const KEYS = ['routes', 'leftOut', 'languages', 'pairs', 'except'];
const said = (value) => typeof value === 'string' && value.trim() !== '';

/** What is wrong with the settings: one line each. */
export function settingsProblems(pages) {
  const out = Object.keys(pages)
    .filter((k) => !KEYS.includes(k))
    .map((k) => `pageCheck.${k} is no setting of the page check`);
  const list = (key) => (Array.isArray(pages[key]) ? pages[key] : []);
  for (const key of ['routes', 'languages'])
    if (!list(key).length || !list(key).every(said))
      out.push(`pageCheck.${key} lists at least one text`);
  if (!Array.isArray(pages.pairs))
    out.push('pageCheck.pairs is a list ([] when the app has no colours of its own)');
  for (const p of list('pairs'))
    if (!/^--/.test(p?.text) || !/^--/.test(p?.on) || !(p.least === undefined || p.least > 1))
      out.push(
        `pageCheck.pairs: ${JSON.stringify(p)} needs a token in text and in on; least is a number above 1`,
      );
  for (const { route, reason } of list('leftOut')) {
    if (!said(route) || !said(reason))
      out.push(`pageCheck.leftOut: ${route} needs a route and a reason`);
    if (list('routes').includes(route)) out.push(`pageCheck: ${route} is in routes and in leftOut`);
  }
  for (const e of list('except')) {
    if (!FAULTS.includes(e?.fault))
      out.push(`pageCheck.except: fault is one of ${FAULTS.join(', ')}: ${JSON.stringify(e)}`);
    if (!said(e?.reason)) out.push(`pageCheck.except: ${JSON.stringify(e)} needs a reason`);
    if (e?.fault !== 'view' && !said(e?.selector))
      out.push(`pageCheck.except: ${JSON.stringify(e)} needs a selector`);
  }
  return out;
}

/** The paths of the pages in a routes file and in the ones it loads. `/x/*`: what is under /x cannot be read here. */
export function routePaths(ts, file, read, exists, under = '') {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const out = [];
  const isRoute = (n) =>
    ts.isObjectLiteralExpression(n) && n.properties.some((p) => p.name?.getText(source) === 'path');
  const join = (path) => `${under}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  const each = (list, parent) => {
    for (const n of list.elements) if (isRoute(n)) route(n, parent);
  };
  const route = (n, parent) => {
    const part = Object.fromEntries(
      n.properties.filter((p) => p.name).map((p) => [p.name.getText(source), p]),
    );
    const text = part.path.initializer;
    if (!text || !ts.isStringLiteralLike(text) || text.text === '**' || part.redirectTo) return;
    const path = `${parent}/${text.text}`;
    if (part.children?.initializer && ts.isArrayLiteralExpression(part.children.initializer))
      return each(part.children.initializer, path);
    if (!part.children && !part.loadChildren) return out.push(join(path));
    const from = /import\(\s*['"]([^'"]+)['"]/.exec(part.loadChildren?.getText(source) ?? '')?.[1];
    const next = from && `${posix.join(posix.dirname(file), from.replace(/\.js$/, ''))}.ts`;
    if (next && next !== file && exists(next))
      out.push(...routePaths(ts, next, read, exists, join(path)));
    else out.push(join(`${path}/*`));
  };
  const visit = (n) => {
    if (ts.isArrayLiteralExpression(n) && n.elements.some(isRoute)) each(n, '');
    else ts.forEachChild(n, visit);
  };
  visit(source);
  return [...new Set(out)];
}

/** The paths no listed route opens, and none is left out for. */
export function unlisted(paths, pages) {
  const plain = (r) => r.replace(/^\/?#/, '').replace(/[?#].*$/, '');
  const listed = pages.routes.map(plain);
  const out = (pages.leftOut ?? []).map((l) => l.route);
  return paths.filter((path) => {
    const parts = path
      .split('/')
      .map((p) => (p.startsWith(':') ? '[^/]+' : p === '*' ? '.*' : p.replace(/\W/g, '\\$&')));
    const pattern = new RegExp(`^${parts.join('/').replace(/\/\.\*$/, '(?:/.*)?')}$`);
    return !out.includes(path) && ![...listed, ...out].some((r) => pattern.test(r));
  });
}
