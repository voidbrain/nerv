// @ts-check
// F-130-T49: /full follows the request that runs, as the old page did. Joins the real service (makeServer over an
// in-memory store) and the production build (run `npm run build` first): with nothing picked a running sortie is picked
// by itself, without scrolling the page or moving the focus, and let go when it ends; one the owner let go stays
// let go while another runs. Axe clean, 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

test('F-130-T49 join: /full picks the running sortie by itself', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pick-web-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:');
  const running = store.ledger.openSortie('owner', 'Neutral running sortie', 'trusted');
  const token = 'f'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  const button = (/** @type {string} */ id) => `document.querySelector('nerv-sorties-panel [data-key="${id}"] button')`;
  const pressed = (/** @type {string} */ id) => `${button(id)}?.getAttribute('aria-pressed') === 'true'`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page('Page.navigate', { url: origin + '/full#code=' + login.code });
      await until(pressed(running), 30000);
      assert.equal(await evaluate('scrollY'), 0, 'the pick does not scroll the page');
      assert.equal(await evaluate('document.activeElement === document.body'), true, 'nor move the focus');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(axeRun('nerv-sortie-flow')), { violations: [], undecided: [] }, 'axe');
      assert.doesNotMatch(await evaluate(`document.querySelector('.moving-here').innerText`), /remind|model/i);

      // It ends: the pick it made by itself is let go.
      store.ledger.close(running, 'done');
      await until(`!(${pressed(running)})`, 30000);

      // The owner picks it, then lets it go: a sortie that runs next is not picked by itself.
      await evaluate(`${button(running)}.click()`);
      await until(pressed(running), 10000);
      await evaluate(`${button(running)}.click()`);
      const next = store.ledger.openSortie('owner', 'Neutral second sortie', 'trusted');
      await until(`!!${button(next)}`, 30000);
      await new Promise((done) => setTimeout(done, 3000));
      assert.equal(await evaluate(pressed(next)), false, 'nothing is picked until a request is sent');

      await page('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await new Promise((done) => setTimeout(done, 400));
      assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true, 'no sideways scroll at 390 px');
      assert.deepEqual(errors, [], 'no page errors');
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
