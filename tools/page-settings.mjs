// F-173-T48: the settings of tools/page-check.mjs (`pageCheck` in .harness.json), and the routes of the app they are compared
// with. Copied from the project harness `angular/tools/`.
import { posix } from 'node:path';

export const FAULTS = ['wider', 'cut', 'covered', 'colours', 'words', 'keyboard', 'view'];
const KEYS = ['routes', 'routesIn', 'leftOut', 'languages', 'pairs', 'except'];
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
  const files = [pages.routesIn ?? []].flat();
  if (pages.routesIn !== undefined && (!files.length || !files.every(said)))
    out.push('pageCheck.routesIn is the path of the routes file, or a list of paths');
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

/**
 * The paths of the pages in a routes file and in the ones it loads. `/x/*`: what is under /x cannot be read here.
 * `unread` gets what stands in a list and is no route written out: { file, line, text }. `lists` counts the lists.
 */
export function routePaths(ts, file, read, exists, { under = '', unread = [], lists = [] } = {}) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const out = [];
  const isRoute = (n) =>
    ts.isObjectLiteralExpression(n) && n.properties.some((p) => p.name?.getText(source) === 'path');
  const join = (path) => `${under}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  const cannot = (n) => {
    const line = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
    const text = n.getText(source).replace(/\s+/g, ' ').slice(0, 60);
    if (!unread.some((u) => u.file === file && u.line === line && u.text === text))
      unread.push({ file, line, text });
  };
  const each = (list, parent) => {
    lists.push(file);
    for (const n of list.elements)
      if (ts.isObjectLiteralExpression(n)) route(n, parent);
      else cannot(n);
  };
  const route = (n, parent) => {
    const part = Object.fromEntries(
      n.properties.filter((p) => p.name).map((p) => [p.name.getText(source), p]),
    );
    if (part.redirectTo) return;
    const text = part.path?.initializer;
    if (!text || !ts.isStringLiteralLike(text)) return cannot(part.path ?? n);
    if (text.text === '**') return;
    const path = `${parent}/${text.text}`;
    if (part.children?.initializer && ts.isArrayLiteralExpression(part.children.initializer))
      return each(part.children.initializer, path);
    if (part.children) cannot(part.children);
    if (!part.children && !part.loadChildren) return out.push(join(path));
    const from = /import\(\s*['"]([^'"]+)['"]/.exec(part.loadChildren?.getText(source) ?? '')?.[1];
    const next = from && `${posix.join(posix.dirname(file), from.replace(/\.js$/, ''))}.ts`;
    if (next && next !== file && exists(next))
      out.push(...routePaths(ts, next, read, exists, { under: join(path), unread, lists }));
    else out.push(join(`${path}/*`));
  };
  const plain = (n) => {
    while (
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isParenthesizedExpression(n) ||
      ts.isTypeAssertionExpression(n)
    )
      n = n.expression;
    return n;
  };
  // a constant of the file that says it is a list of routes, whatever it holds
  const isList = (n) =>
    ts.isVariableDeclaration(n) &&
    n.initializer &&
    n.parent.parent.parent === source &&
    (/\bRoutes?\b/.test(n.type?.getText(source) ?? '') ||
      (ts.isSatisfiesExpression(n.initializer) &&
        /\bRoutes?\b/.test(n.initializer.type.getText(source))) ||
      /^routes$/i.test(n.name.getText(source)));
  const visit = (n) => {
    if (isList(n)) {
      const list = plain(n.initializer);
      if (ts.isArrayLiteralExpression(list)) each(list, '');
      else {
        lists.push(file);
        cannot(list);
      }
    } else if (ts.isArrayLiteralExpression(n) && n.elements.some(isRoute)) each(n, '');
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
