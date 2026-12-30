// @ts-check
// Harness 18.4.0: the page check opens the routes `pageCheck` in .harness.json lists. The harness compares that list with
// a file named app.routes.ts; NERV's routes stand in web/src/app.ts, so this test compares them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { routePaths, settingsProblems, unlisted } from '../tools/page-settings.mjs';

const pages = JSON.parse(readFileSync('.harness.json', 'utf8')).pageCheck;
const read = (/** @type {string} */ file) => readFileSync(file, 'utf8');

test('pageCheck lists every route of web/src/app.ts, and one that is missing is named', () => {
  assert.deepEqual(settingsProblems(pages), []);
  const paths = routePaths(ts, 'web/src/app.ts', read, existsSync);
  assert.ok(paths.includes('/') && paths.includes('/coding/jobs/:job'), paths.join(' '));
  assert.deepEqual(unlisted(paths, pages), []);
  const without = { ...pages, routes: pages.routes.filter((/** @type {string} */ route) => route !== '/apps') };
  assert.deepEqual(unlisted(paths, without), ['/apps']);
});

/** Routes the axe pass leaves out: none is a main page. */
const NO_MAIN_PAGE = {
  '/apps/open': 'the tab that waits until an app answers',
  '/coding/jobs': 'a page under Coding',
  '/coding/jobs/:job': 'a page under Coding',
};

test('the axe pass opens every main route of web/src/app.ts, and one that is missing is named', () => {
  const said = read('test/axe-routes.browser.mjs');
  assert.match(said, /^test\('@axe /m);
  assert.match(said, /axeRoutes\(Object\.keys\(ROUTES\)/);
  const list = /^const ROUTES = \{\n([\s\S]*?)^\};/m.exec(said)?.[1] ?? '';
  const opened = [...list.matchAll(/^ {2}'([^']+)':/gm)].map((m) => m[1]);
  const missing = (/** @type {string[]} */ open) =>
    routePaths(ts, 'web/src/app.ts', read, existsSync).filter(
      (r) => !open.includes(r) && !Object.hasOwn(NO_MAIN_PAGE, r),
    );
  assert.deepEqual(missing(opened), []);
  assert.deepEqual(missing(opened.filter((r) => r !== '/print')), ['/print']);
});

test('a check that does not run in NERV yet is named with its open step, which NERV then counts as open', () => {
  const { notRunning } = JSON.parse(read('docs/rules-enforced.json'));
  assert.equal(notRunning['1e2fe08b'], 'F-191-T28', 'every page passes the page check');
  const said = JSON.parse(read('tools/rules-enforced.json'));
  for (const [id, step] of Object.entries(notRunning)) {
    assert.equal((said.rules[id] ?? said.procedures[id])?.by, 'check', `${id} is an answer of the harness`);
    const { status } = JSON.parse(read(`docs/work/tasks/${step}.json`));
    assert.ok(['planned', 'ready'].includes(status), `${step} is ${status}: take ${id} out, its check runs now`);
  }
});
