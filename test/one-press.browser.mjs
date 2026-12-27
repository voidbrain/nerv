// @ts-check
// B-607: one press, one action on every page. On the Dashboard, against the real service and with real key events (run
// `npm run build` first): Enter held down on Remember and on Pair a device sends one request each, and so do two quick
// clicks; a text field, a text area and a slider keep the key's repeat. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { hold, homeService } from './fixtures/home.mjs';

test('B-607: a held Enter and two quick clicks act once on the Dashboard', { timeout: 180000 }, async () => {
  await homeService(async ({ store, origin, code }) => {
    const { memory } = store;
    store.lilith = {
      list: async () => memory.list(),
      episodes: async () => [],
      add: async (/** @type {string} */ text) => memory.add(text, 'owner'),
    };
    await browser(async ({ page, evaluate, until, errors }) => {
      // Every change the page sends, answered after a moment.
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const send = window.fetch; window.sent = [];
          window.fetch = async (...a) => { const m = a[1]?.method;
            if (m && m !== 'GET') { window.sent.push(m + ' ' + a[0]);
              if (window.hang) { window.hang = false; await new Promise(() => {}); } await new Promise((d) => setTimeout(d, 200)); }
            return send(...a); }; }`,
      });
      await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
      const remember = `document.querySelector('[data-testid="li-remember"] button')`;
      const pair = `document.querySelector('[data-testid="st-pair"]')`;
      await until(`!!${remember} && !!${pair}`, 30000);
      const sent = (/** @type {string} */ path) =>
        evaluate(`window.sent.filter((s) => s.endsWith('/api/${path}')).length`);
      const write = (/** @type {string} */ text) =>
        evaluate(
          `{ const i = document.querySelector('#li-new'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); }`,
        );
      const rest = () => new Promise((done) => setTimeout(done, 800));

      await write('Neutral fact one');
      await evaluate(`${remember}.focus()`);
      await hold(page, 'Enter', 1500);
      await rest();
      assert.equal(await sent('memory'), 1, 'Enter held on Remember');
      await write('Neutral fact two');
      await evaluate(`${remember}.click(); ${remember}.click()`);
      await rest();
      assert.deepEqual(
        memory
          .list()
          .map((/** @type {{ text: string }} */ f) => f.text)
          .sort(),
        ['Neutral fact one', 'Neutral fact two'],
      );

      await evaluate(`${pair}.focus()`);
      await hold(page, 'Enter', 1500);
      await rest();
      assert.equal(await sent('device/codes'), 1, 'Enter held on Pair a device');
      await evaluate(`${pair}.click(); ${pair}.click()`);
      await rest();
      assert.equal(await sent('device/codes'), 2, 'two quick clicks ask for one code more');

      // B-607-T02: a heading that folds opens once.
      await evaluate(`{ const s = document.querySelector('nerv-settings-panel details.advanced summary');
        window.folds = 0; s.addEventListener('click', () => window.folds++); s.focus(); }`);
      await hold(page, 'Enter', 800);
      assert.deepEqual(
        await evaluate(`[window.folds, document.querySelector('nerv-settings-panel details.advanced').open]`),
        [1, true],
      );

      // B-607-T02: a press that never gets an answer counts again after 30 s, and the page says so.
      const said = `(document.querySelector('[data-testid="change-resent"]')?.textContent ?? '').trim()`;
      await evaluate(`window.hang = true; ${pair}.click(); ${pair}.click()`);
      await rest();
      assert.deepEqual([await sent('device/codes'), await evaluate(said)], [3, '']);
      await evaluate(`{ const now = Date.now; Date.now = () => now() + 31000; ${pair}.click(); }`);
      await until(`${said} !== ''`, 5000);
      assert.equal(
        await evaluate(said),
        'NERV did not answer the first time, so your change was sent again. Check the result: it may have counted twice.',
      );
      assert.equal(await sent('device/codes'), 4);
      // A button outside the page is pressed by nobody: its change stands for one the page sends by itself.
      const reload = `document.querySelector('[data-testid="st-reload"]')`;
      await evaluate(
        `{ const b = ${reload}, next = b.nextSibling, home = b.parentNode; b.remove(); b.click(); home.insertBefore(b, next); }`,
      );
      await until(`!${reload}.disabled`, 5000);
      assert.deepEqual([await sent('models/reload'), (await evaluate(said)) !== ''], [1, true]);
      await evaluate(`${reload}.click()`);
      await until(`${said} === ''`, 5000);
      assert.equal(await sent('models/reload'), 2);

      // Writing and sliding keep the repeat.
      await evaluate(`{ const box = document.createElement('div');
        box.innerHTML = '<textarea id="lines"></textarea><input id="slide" type="range" value="0">';
        document.querySelector('nerv-app').append(box); document.querySelector('#li-new').focus(); }`);
      await hold(page, ' ', 400);
      assert.ok((await evaluate(`document.querySelector('#li-new').value.length`)) > 2, 'a letter in a text field');
      await evaluate(`document.querySelector('#lines').focus()`);
      await hold(page, 'Enter', 400);
      assert.ok((await evaluate(`document.querySelector('#lines').value.length`)) > 2, 'new lines in a text area');
      await evaluate(`document.querySelector('#slide').focus()`);
      await hold(page, 'ArrowRight', 400);
      assert.ok((await evaluate(`Number(document.querySelector('#slide').value)`)) > 2, 'an arrow on a slider');
      assert.deepEqual(errors, []);
    });
  });
});
