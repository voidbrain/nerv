// @ts-check
// F-191-T28: the harness's page check (tools/page-check.mjs) on every route of NERV, with `pageCheck` of .harness.json and
// NERV's own CDP driver (test/fixtures/browser.mjs), on invented data. The call:
//
//   const report = await checkPages(JSON.parse(readFileSync('.harness.json', 'utf8')).pageCheck, {
//     open, evaluate, press, picture, // below: a route in a language, a width and a theme; the keyboard; a picture
//   });
//   assert.equal(report.text, '');
//
// A finding is repaired, or stands in `pageCheck.except` with its reason; a false finding goes to the harness, never into a
// changed copy. CI keeps the folder page-pictures/ as the artifact page-pictures, also when this fails. In Chrome (run
// `npm run build` first); its group in evals/suite.json has a longer time limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { checkPages } from '../tools/page-check.mjs';
import { drawnApps } from './fixtures/apps-rows.mjs';
import { browser } from './fixtures/browser.mjs';

/** The expression that is true once a route has drawn, in both languages and at every width (a phone opens the Workshop as a tree); a route not named waits for its first heading. */
const DRAWN = {
  '/': `!!document.querySelector('nerv-home nerv-home-chat bx-composer')`,
  '/full': `['Connected · live', 'Connesso · in diretta'].includes(document.querySelector('nerv-dashboard [role=status]')?.textContent.trim())`,
  '/workshop': `document.querySelectorAll('nerv-work-graph .wg-node[data-node-id]').length === 2 || !!document.querySelector('nerv-work-graph [data-testid="wg-tree-group"]')`,
  '/gauntlet': `!!document.querySelector('nerv-gauntlet-panel [data-testid="ga-results"] tbody tr')`,
  '/coding': `!!document.querySelector('nerv-coding-jobs-card .empty')`,
  '/apps': `!!document.querySelector('nerv-apps-page [data-app="atlas"]')`,
  '/print': `!!document.querySelector('nerv-print-page bx-file-drop')`,
};
const FALLBACK = `!!document.querySelector('nerv-app h1, nerv-app h2, nerv-app [role=status], nerv-app [role=alert]')`;

/** Keys the keyboard of the page check presses: key, code and the virtual key code. */
const KEYS = {
  Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
  Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
};

test('@pages every page of NERV passes the page check', { timeout: 850000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-page-check-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-page-check-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const ids = ['alpha:F-001-T01', 'alpha:F-001-T02'];
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: ids.map((id) => ({
      id,
      repo: 'alpha',
      stepId: id.split(':')[1],
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    })),
    edges: [],
    repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
    lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
  });
  // NERV's saved language, as the runtime keeps it.
  /** @type {'it' | 'en'} */
  let saved = 'en';
  Object.assign(store, {
    languageSettings: () => ({ language: saved }),
    setLanguage: (/** @type {'it' | 'en'} */ next) => ({ language: (saved = next) }),
  });
  store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
  const token = 'x'.repeat(32);
  const server = makeServer(store, token, {
    webRoot: root,
    language: 'en',
    timeZone: 'Europe/Rome',
    apps: async () => ({ status: 200, body: { mac: true, apps: drawnApps() } }),
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const authorization = { authorization: 'Bearer ' + token };
  try {
    await browser(async ({ page, evaluate, until }) => {
      let language = '';
      const report = await checkPages(JSON.parse(readFileSync('.harness.json', 'utf8')).pageCheck, {
        open: async (
          /** @type {string} */ route,
          /** @type {{ width: number, height: number, theme: string, language: string }} */ view,
        ) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width: view.width,
            height: view.height,
            deviceScaleFactor: 1,
            mobile: view.width < 600,
          });
          await page('Emulation.setEmulatedMedia', {
            features: [
              { name: 'prefers-color-scheme', value: view.theme },
              { name: 'prefers-reduced-motion', value: 'reduce' },
            ],
          });
          // The page follows NERV's saved language: it is saved when the view asks another one.
          if (view.language !== language) {
            const answer = await fetch(origin + '/api/settings/language', {
              method: 'PUT',
              headers: { ...authorization, 'content-type': 'application/json' },
              body: JSON.stringify({ language: view.language }),
            });
            assert.equal(answer.status, 200, 'the language is saved');
            language = view.language;
          }
          const login = await (
            await fetch(origin + '/api/session/codes', { method: 'POST', headers: authorization })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + route + '#code=' + login.code });
          await until(DRAWN[/** @type {keyof typeof DRAWN} */ (route)] ?? FALLBACK, 30000);
        },
        evaluate,
        press: async (/** @type {keyof typeof KEYS} */ key) => {
          for (const type of ['keyDown', 'keyUp']) await page('Input.dispatchKeyEvent', { type, key, ...KEYS[key] });
        },
        picture: async (/** @type {string} */ path) => {
          const { data } = await page('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
          writeFileSync(path, Buffer.from(data, 'base64'));
        },
      });
      assert.equal(report.text, '', report.text);
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
