// @ts-check
// B-154-T03: a page-wide axe of the old /dashboard/ in every Theme · Mode · Colour, signed out (the shadow demo with
// its banner) and signed in: no violation and no undecided colour contrast, except the MAGI seats, which
// test/angular.browser.mjs measures with textContrast, and the texts axe cannot decide that this test measures with
// textContrast itself. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

/** Texts axe leaves undecided, each with the check that measures them. */
const MEASURED = {
  // B-154: text over a MAGI seat is drawn over an SVG polygon, which axe cannot measure; textContrast does.
  '.mseat': 'measured by textContrast against the seat polygon fill (test/angular.browser.mjs)',
  // The arrows between sortie steps are a single non-text glyph, and a Tree of Life label overlaps its node's border.
  '.tarrow': 'measured by textContrast below, in every combination',
  '.snode .sn': 'measured by textContrast below, in every combination',
  // On Linux CI the EVA MAGI title's Tiferet label (its Hebrew word) overlaps its neighbour, so axe leaves it undecided.
  '.mtitle > span[title="Beauty"]': 'measured by textContrast below, in every combination',
};

test('B-154-T03: the whole old dashboard passes axe in every Theme · Mode · Colour', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-dashboard-axe-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-dashboard-axe-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
    lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
  });
  store.ledger.openSortie('owner', 'Neutral sortie', 'trusted');
  const token = 'x'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      /** @type {string[]} */
      const failures = [];
      for (const signedIn of [false, true]) {
        let hash = '';
        if (signedIn) {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          hash = '#code=' + login.code;
        }
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/dashboard/' + hash });
        await until(`!!document.getElementById('clock-date')?.textContent`, 30000);
        await evaluate(AXE_SOURCE);
        /** @param {string} id @param {string} value */
        const pick = (id, value) =>
          evaluate(
            `(()=>{const s=document.getElementById('${id}');s.value='${value}';s.dispatchEvent(new Event('change'))})()`,
          );
        for (const theme of ['eva', 'simple'])
          for (const mode of ['dark', 'light'])
            for (const accent of ['orange', 'blue', 'green', 'violet', 'ochre', 'mono']) {
              await pick('theme', theme);
              await pick('mode', mode);
              await pick('accent', accent);
              const found = await evaluate(axeRun(undefined, MEASURED));
              const low = await evaluate(textContrast('.tarrow, .snode .sn, .mtitle > span[title="Beauty"]'));
              if (found.violations.length || found.undecided.length || low.length)
                failures.push(
                  `${signedIn ? 'signed in' : 'signed out'} · ${theme} · ${mode} · ${accent}: ${JSON.stringify({ ...found, low })}`,
                );
            }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
      assert.deepEqual(errors, [], 'no page errors');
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
