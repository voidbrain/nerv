// @ts-check
// B-468-T01: "show the recipe" on Home, and the same answer in Comms on /full: Bricks' recipe card stands under
// Misato's reply and its photo is drawn. The real service and its page policy, the production build (run
// `npm run build` first); the photo is asked with the sign-in in the header only. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execute } from '../src/executors.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';

// A 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SAY = {
  en: { ask: 'Show the oat cake recipe', reply: 'Here is the recipe.' },
  it: { ask: 'Mostra la ricetta della torta di avena', reply: 'Ecco la ricetta.' },
};

for (const lang of /** @type {const} */ (['en', 'it']))
  test(`B-468: a recipe card shows its photo under Misato's answer (${lang})`, { timeout: 180000 }, () =>
    homeService(async ({ store, origin, code }) => {
      const doc = store.documents.save({ title: 'Oat cake', category: 'recipes', body: '200 g oats\n100 ml water' });
      const bytes = Buffer.from(PNG, 'base64');
      const photo = store.photos.attach({ ownerKind: 'recipe', ownerId: doc.id, bytes, caption: 'Plated' });
      store.chat = async (/** @type {string} */ message, /** @type {string} */ conversation) => {
        const sortieId = store.ledger.openSortie('misato', message, 'trusted');
        store.ledger.note(sortieId, 'misato.request', { text: message, conversation });
        const args = { id: doc.id };
        store.ledger.note(sortieId, 'misato.step', {
          step: { outcome: 'grant', tool: 'docs.show', args, result: execute(store, 'docs.show', args) },
        });
        store.ledger.reply(sortieId, SAY[lang].reply);
        return { sortieId, reply: SAY[lang].reply, steps: [], waiting: [] };
      };
      await browser(async ({ page, evaluate, until, errors, on }) => {
        /** @type {{ url: string, signed: boolean }[]} */
        const asked = [];
        on('Network.requestWillBeSent', (/** @type {any} */ { request }) => {
          if (!request.url.startsWith('blob:') && request.url.includes(photo.id))
            asked.push({ url: request.url, signed: /^Bearer ./.test(request.headers.Authorization ?? '') });
        });
        await page('Network.enable');
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`!!document.querySelector('nerv-home-chat bx-composer input')`, 30000);
        await evaluate(
          `(() => { const i = document.querySelector('nerv-home-chat bx-composer input'); i.value = ${JSON.stringify(SAY[lang].ask)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.closest('form').requestSubmit(); })()`,
        );
        for (const where of ['nerv-home-chat', 'nerv-comms-panel']) {
          if (where === 'nerv-comms-panel') await page('Page.navigate', { url: origin + '/full' });
          const inside = `document.querySelector('${where} [data-who="misato"] bx-recipe-card')`;
          for (const width of [1280, 390]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: width < 600,
            });
            await until(`!!${inside}`, 30000);
            await evaluate(`${inside}.scrollIntoView({ block: 'center' })`);
            await until(`${inside}.querySelector('img')?.naturalWidth > 0`, 15000);
            assert.match(await evaluate(`${inside}.textContent`), /Oat cake\s*200 g oats\s*100 ml water\s*Plated/);
            assert.equal(await evaluate(`${inside}.querySelector('img').alt`), 'Plated');
            const colour = (/** @type {string} */ part) =>
              evaluate(`getComputedStyle(${inside}.querySelector('.bx-recipe-card-${part}')).color`);
            assert.equal(await colour('body'), await colour('title'), 'the recipe reads as text, not as code');
            const fits = `(() => { const c = ${inside}.getBoundingClientRect(); return c.left >= 0 && c.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`;
            assert.equal(await evaluate(fits), true, `${where} at ${width} px: the card stays in the page`);
          }
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun(`${where} bx-recipe-card`)), { violations: [], undecided: [] }, where);
        }
        assert.ok(asked.length >= 2, 'the photo came from the service on both pages');
        assert.deepEqual(
          asked.filter((a) => !a.signed || a.url !== origin + photo.url),
          [],
          'every request for it is signed in, with nothing in its address',
        );
        assert.deepEqual(errors, []);
      });
    }, lang),
  );
