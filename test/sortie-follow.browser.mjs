// @ts-check
// F-130-T49: with nothing picked, /full shows the sortie that runs and lets it go at its end, and shows the one of a
// request just sent, as the old page does; what the owner picks or lets go stays so, and the page neither scrolls nor
// moves the focus. The real service (makeServer over an in-memory store) and the production build (`npm run build`
// first), in both looks, light and dark, wide and 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

const LOOKS = /** @type {const} */ ([
  ['en', 'simple', 'light', 1440],
  ['it', 'simple', 'dark', 390],
  ['it', 'eva', 'light', 1440],
  ['en', 'eva', 'dark', 390],
]);

for (const [language, theme, mode, width] of LOOKS)
  test(
    `F-130-T49 join: the page follows what runs (${language}, ${theme}, ${mode}, ${width})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-follow-web-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:');
      const open = (/** @type {string} */ title) => store.ledger.openSortie('misato', title, 'trusted');
      const ended = open('Neutral ended request');
      store.ledger.close(ended, 'done');
      /** @type {((v: unknown) => void) | null} */
      let answer = null;
      let sent = '';
      Object.assign(store, {
        chat: async () => {
          sent = open('Neutral sent request');
          store.ledger.note(sent, 'misato.request', { text: 'Neutral sent request', conversation: 'dashboard:7f' });
          return new Promise((done) => (answer = done));
        },
      });
      const token = 'w'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 500,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin });
          await evaluate(
            `localStorage.setItem('nerv.language', '${language}'); localStorage.setItem('nerv.workspace.theme', '${JSON.stringify({ theme, mode, accent: 'orange' })}')`,
          );
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          const button = (/** @type {string} */ id) =>
            `document.querySelector('nerv-sorties-panel [data-key="${id}"] button')`;
          const picked = `[...document.querySelectorAll('nerv-sorties-panel [data-key]')].filter((e) => e.querySelector('button[aria-pressed="true"]')).map((e) => e.dataset.key).join()`;
          const code = (/** @type {string} */ id) => 'S-' + id.slice(0, 4).toUpperCase();
          const flow = `document.querySelector('nerv-sortie-flow [data-testid="fl-sortie"]').textContent.trim()`;
          const places = `JSON.stringify([scrollY, ...[...document.querySelectorAll('.board, .board > .col')].map((e) => e.scrollTop), document.activeElement.tagName, document.activeElement.id])`;
          await until(`!!${button(ended)}`, 30000);
          assert.equal(await evaluate(picked), '', 'nothing runs: nothing is picked');

          // What runs is picked, without a jump, and let go when it ends.
          await evaluate(`document.querySelector('.so-search').focus({ preventScroll: true })`);
          const stood = await evaluate(places);
          const first = open('Neutral running request');
          await until(`${picked} === '${first}' && ${flow} === '${code(first)}'`, 15000);
          await new Promise((done) => setTimeout(done, 600));
          assert.equal(await evaluate(places), stood, 'the page and the focus stay where they are');
          await evaluate(AXE_SOURCE);
          // What axe cannot decide on the tree's drawn boxes is measured in test/sortie-flow.browser.mjs.
          assert.deepEqual((await evaluate(axeRun('nerv-dashboard'))).violations, []);
          assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scroll');
          store.ledger.close(first, 'done');
          await until(`${picked} === '' && ${flow} === ''`, 15000);

          // One the owner lets go is not picked again; the request just sent is, and stays after its end.
          const second = open('Neutral second request');
          await until(`${picked} === '${second}'`, 15000);
          await evaluate(`${button(second)}.click()`);
          store.ledger.note(second, 'misato.request', { text: 'Something moved', conversation: 'cli' });
          const third = open('Neutral third request');
          await until(`!!${button(third)}`, 15000);
          assert.equal(await evaluate(picked), '', 'the owner let it go');
          const send = () =>
            evaluate(`(() => {
            const input = document.querySelector('nerv-comms-panel bx-composer input');
            input.value = 'Neutral sent request';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('nerv-comms-panel bx-composer form').requestSubmit();
          })()`);
          await send();
          for (let i = 0; i < 100 && !sent; i++) await new Promise((done) => setTimeout(done, 50));
          await until(`${picked} === '${sent}' && ${flow} === '${code(sent)}'`, 15000);
          store.ledger.reply(sent, 'Neutral answer');
          store.ledger.close(sent, 'done');
          /** @type {any} */ (answer)({ sortieId: sent, reply: 'Neutral answer', steps: [], waiting: [] });
          await until(`document.querySelector('nerv-comms-panel').textContent.includes('Neutral answer')`, 15000);
          assert.equal(await evaluate(picked), sent, 'it stays after its end');

          // One the owner picks by hand is not taken away, by what runs or by what is sent.
          await evaluate(`${button(ended)}.click()`);
          const before = sent;
          await send();
          for (let i = 0; i < 100 && sent === before; i++) await new Promise((done) => setTimeout(done, 50));
          await until(`!!${button(sent)}`, 15000);
          assert.equal(await evaluate(picked), ended, "the owner's choice stays");

          // A request that ends without a sortie waits for none: the next one, from another page, is not taken for it.
          await evaluate(`${button(ended)}.click()`);
          await until(`${picked} === ''`, 15000);
          Object.assign(store, {
            chat: async () => {
              throw new Error('Neutral failure');
            },
          });
          await send();
          await until(`document.querySelector('nerv-comms-panel').textContent.includes('Neutral failure')`, 15000);
          const other = open('Neutral request of another page');
          store.ledger.note(other, 'misato.request', { text: 'Neutral request', conversation: 'dashboard:8a' });
          await until(`!!${button(other)}`, 15000);
          await new Promise((done) => setTimeout(done, 300));
          assert.equal(await evaluate(picked), '', 'the request of another page is not the one that failed');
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
    },
  );
