// @ts-check
// F-163-T07: two invented bases with different default colours, in Chrome against the real service and the production
// build (run `npm run build` first): a browser that chose no colour shows the base's, on the workspace and on the old
// dashboard, also after another choice (the mode); a colour chosen there is kept. No real model runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';

const BASES = [
  { baseId: 'LAB-07', name: 'Lab', accent: 'green' },
  { baseId: 'LAB-08', name: 'Shed', accent: 'ochre' },
];

test(
  'F-163-T07: a base’s own colour until this browser chooses one, on both dashboards',
  { timeout: 120000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-base-accent-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const token = 'c'.repeat(32);
    try {
      await browser(async ({ page, evaluate, until }) => {
        for (const own of BASES) {
          const store = /** @type {any} */ (new Store(':memory:'));
          store.bases = async () =>
            BASES.map((b) => ({ ...b, status: 'enrolled', self: b === own, online: b === own, lastSeen: null }));
          store.dashboards = () => ({ self: own.baseId, origins: [] });
          const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
          await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
          const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
          const open = async (/** @type {string} */ path) => {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
          };
          const pick = (/** @type {string} */ select, /** @type {string} */ value) =>
            evaluate(
              `(() => { const s = ${select}; s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`,
            );
          const workspace = (/** @type {string} */ accent) =>
            until(`document.documentElement.dataset.accent === ${JSON.stringify(accent)}`);
          const old = (/** @type {string} */ accent) =>
            until(`document.body.classList.contains(${JSON.stringify('accent-' + accent)})`);
          const MODE = `[...document.querySelectorAll('nerv-display-controls select')].find((s) => [...s.options].some((o) => o.value === 'auto'))`;
          const COLOUR = `[...document.querySelectorAll('nerv-display-controls select')].find((s) => [...s.options].some((o) => o.value === 'ochre'))`;
          try {
            // The old dashboard first: no list of bases is kept in this browser yet.
            await open('/dashboard/');
            await old(own.accent);
            await pick(`document.getElementById('mode')`, 'light');
            await open('/dashboard/');
            await until(`document.body.classList.contains('mode-light')`);
            await old(own.accent);
            await pick(`document.getElementById('accent')`, 'blue');
            await open('/dashboard/');
            await old('blue');

            await open('/full');
            await workspace(own.accent);
            await until(`!!${MODE}`);
            await pick(MODE, 'light');
            await open('/full');
            await until(`document.documentElement.style.colorScheme === 'light'`);
            await workspace(own.accent);
            await until(`!!${COLOUR}`);
            await pick(COLOUR, 'orange');
            await workspace('orange');
            await open('/full');
            await until(`(localStorage.getItem('nerv.bases') ?? '').includes('LAB-08') && !!${COLOUR}`);
            assert.equal(
              await evaluate(`document.documentElement.dataset.accent`),
              'orange',
              'the chosen colour stays',
            );
          } finally {
            await new Promise((done) => {
              server.close(done);
              server.closeAllConnections();
            });
            store.close();
          }
        }
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
