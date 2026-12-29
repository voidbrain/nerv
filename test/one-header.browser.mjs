// @ts-check
// F-245-T06: every NERV page has the same header: the links to the other pages, the queues, the rings and one Display
// menu with the language, theme, mode and colour. Before, Home and Print had headers of their own (Print's had neither
// links nor menu), and the Dashboard, Coding, Apps and the Gauntlet showed the pickers in a row. The real service and
// the production build (run `npm run build` first). Neutral invented data.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const PAGES = ['/', '/full', '/workshop', '/coding', '/print', '/apps', '/gauntlet'];

test('F-245-T06 every page has one header with one Display menu', { timeout: 120000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-header-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-header-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  const token = 'h'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const { code } = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      const size = (/** @type {number} */ width, /** @type {boolean} */ mobile) =>
        page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile });
      await size(1440, false);
      const head = `document.querySelector('nerv-page-header bx-app-header')`;
      const menu = `${head}.querySelector('[data-testid="ws-display"]')`;
      for (const [i, path] of PAGES.entries()) {
        await page('Page.navigate', { url: origin + path + (i ? '' : '#code=' + code) });
        await until(
          `location.pathname === ${JSON.stringify(path)} && !!${head}?.querySelector('nerv-pause-all')`,
          30000,
        );
        assert.equal(
          await evaluate(
            `document.querySelectorAll('header').length >= 1 && document.querySelectorAll('nerv-page-header').length`,
          ),
          1,
          path,
        );
        // The pickers are in the menu, closed until asked for, and nowhere else.
        assert.equal(await evaluate(`document.querySelectorAll('nerv-display-controls').length`), 1, `${path} pickers`);
        assert.equal(
          await evaluate(`${menu}.querySelector('nerv-display-controls select').checkVisibility()`),
          false,
          path,
        );
        await evaluate(`${menu}.querySelector('button.bx-tb-more').click()`);
        await until(`${menu}.querySelector('nerv-display-controls select').checkVisibility()`, 5000);
        assert.deepEqual(
          await evaluate(
            `[...${menu}.querySelectorAll('select')].map((s) => s.closest('label').textContent.trim().split(/\\s/)[0])`,
          ),
          ['Lingua', 'Theme', 'Mode', 'Colour'],
          path,
        );
        await evaluate(`${menu}.querySelector('button.bx-tb-more').click()`);
        // The same links in the same order everywhere, and the page itself marked.
        const links = await evaluate(`[...${head}.querySelectorAll('nav a')].map((a) => new URL(a.href).pathname)`);
        assert.deepEqual(links, [...PAGES, '/dashboard/'], path);
        assert.deepEqual(
          await evaluate(
            `[...${head}.querySelectorAll('nav [aria-current=page]')].map((a) => new URL(a.href).pathname)`,
          ),
          [path],
        );
      }
      await evaluate(AXE_SOURCE);
      for (const path of ['/', '/print', '/apps']) {
        await size(1440, false);
        await page('Page.navigate', { url: origin + path });
        await until(
          `location.pathname === ${JSON.stringify(path)} && !!${head}?.querySelector('nerv-pause-all')`,
          30000,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-page-header')), { violations: [], undecided: [] }, `axe ${path}`);
        await size(390, true);
        await new Promise((done) => setTimeout(done, 200));
        assert.ok(
          await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
          `390 px ${path}`,
        );
      }
      assert.deepEqual(errors, []);
    });
  } finally {
    await new Promise((done) => server.close(() => done(undefined)));
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
