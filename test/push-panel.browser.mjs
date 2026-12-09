// @ts-check
// F-130-T04: Notifications on /full against the real service (makeServer) and the production build (run `npm run build`
// first): the panel says whether this page receives pushes and offers Turn on; a tab without PushManager (Safari)
// says to open the Home Screen app instead. Italian and English, axe clean. Subscribing needs a real push service, so
// the subscribe and unsubscribe calls are covered by the shared helper's callers and the owner's device check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    off: 'Push notifications are off on this device.',
    on: 'Turn on',
    tab: /^This tab cannot receive push notifications/,
  },
  it: {
    off: 'Le notifiche push sono spente su questo dispositivo.',
    on: 'Attiva',
    tab: /^Questa scheda non può ricevere notifiche push/,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T04: Notifications on /full offer push, or say a tab cannot (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-push-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-push-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:', undefined, { home });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-push-panel')`;
      const text = (id) => `${panel}.querySelector('[data-testid="${id}"]')?.textContent.trim()`;
      const w = WORDS[language];
      const code = async () =>
        (
          await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json()
        ).code;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
          await until(`${text('pu-state')} === ${JSON.stringify(w.off)}`, 30000);
          assert.equal(await evaluate(text('pu-toggle')), w.on);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-push-panel')), { violations: [], undecided: [] }, 'axe');
          // A Safari tab: no PushManager. The query string makes it a new document (a hash change would not reload).
          await page('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.PushManager;' });
          await page('Page.navigate', { url: origin + '/full?tab=safari#code=' + (await code()) });
          // The page's language arrives from the service after the first paint, so wait for the words, not the element.
          await until(`${w.tab}.test(${text('pu-unavailable')} ?? '')`, 30000);
          assert.equal(await evaluate(`!!${panel}.querySelector('[data-testid="pu-toggle"]')`), false);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
}
