// @ts-check
// B-405-T02 (owner 2026-12-23: "the old page has three columns on a wide screen: same, for eva theme at least"): under
// EVA the full dashboard has the old page's columns: as wide, changing at the same widths, the same parts in each, and
// on a wide screen each scrolling by itself. What the page shows and its code have one order; a theme change moves the
// panels without building them again; the keyboard reaches and scrolls each column; the chat button covers no column's
// end. Simple keeps its one column. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { browser } from './fixtures/browser.mjs';

/** The old page's parts, column by column, by the id each has on the new page (it has them in the same words). */
const LEFT = ['needs', 'sorties', 'next'];
const MIDDLE = ['flow', 'detail', 'comms'];
const RIGHT = ['away', 'health', 'settings', 'usage', 'bases', 'pilots', 'tools', 'skills', 'lilith'];

const ids = `[...document.querySelectorAll('.board > .col')].map((c) => [...c.querySelectorAll('.nerv-panel[id]')].map((p) => p.id))`;
/** @param {string} col the columns' selector */
const boxes = (col) =>
  `[...document.querySelectorAll(${JSON.stringify(col)})].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; })`;

test('B-405-T02: under EVA the full dashboard has the old page’s columns', { timeout: 300000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-eva-cols-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-eva-cols-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const store = new Store(':memory:', undefined, { home });
  // The old page shows approvals only once its memory and usage answer.
  Object.assign(store, {
    modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
    lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
  });
  const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
  store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
  const token = 'c'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const code = async () =>
        (
          await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json()
        ).code;
      /** @param {number} width @param {number} height */
      const size = (width, height) =>
        page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const eva = JSON.stringify({ theme: 'eva', mode: 'dark', accent: 'orange' });
      const WIDTHS = [
        [1920, 1080],
        [1440, 900],
        [1201, 900],
        [1200, 900],
        [721, 900],
        [720, 900],
        [390, 844],
      ];
      await page('Page.navigate', { url: origin + '/dashboard/#code=' + (await code()) });
      await until(`!!document.getElementById('clock-date')?.textContent`, 30000);
      await evaluate(
        `localStorage.setItem('nerv.dashboard.prefs', ${JSON.stringify(eva)}); localStorage.setItem('nerv.workspace.theme', ${JSON.stringify(eva)})`,
      );
      await page('Page.navigate', { url: origin + '/dashboard/' });
      await until(
        `document.body.classList.contains('theme-eva') && document.querySelectorAll('.apcard').length === 1`,
        30000,
      );
      const old = [];
      for (const [w, h] of WIDTHS) {
        await size(w, h);
        old.push(await evaluate(boxes('main.grid > .col')));
      }
      await size(1440, 900);
      const ready = `!!document.querySelector('.so-row') && !!document.querySelector('.nd-card') && !!document.querySelector('nerv-comms-panel bx-composer input') && !!document.querySelector('nerv-lilith-panel .nerv-panel') && !!document.querySelector('nerv-settings-panel input[type=number]')`;
      await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
      await until(ready, 30000);

      const cols = await evaluate(ids);
      assert.deepEqual(
        cols[0].filter((/** @type {string} */ i) => LEFT.includes(i)),
        LEFT,
        'left',
      );
      assert.deepEqual(
        cols[1].filter((/** @type {string} */ i) => MIDDLE.includes(i)),
        MIDDLE,
        'middle',
      );
      assert.deepEqual(
        cols[2].filter((/** @type {string} */ i) => RIGHT.includes(i)),
        RIGHT,
        'right',
      );
      const seen = `[...document.querySelectorAll('.board > .col')].every((c) => { const tops = [...c.querySelectorAll('.nerv-panel')].map((p) => p.getBoundingClientRect().top); return tops.every((t, i) => !i || t > tops[i - 1]); })`;
      assert.equal(await evaluate(seen), true, 'the code has the order that is seen');

      for (const [i, [w, h]] of WIDTHS.entries()) {
        await size(/** @type {number} */ (w), /** @type {number} */ (h));
        assert.deepEqual(await evaluate(boxes('.board > .col')), old[i], `columns at ${w} px`);
        assert.equal(
          await evaluate('document.documentElement.scrollWidth <= innerWidth'),
          true,
          `no wider than ${w} px`,
        );
      }

      // Wide: the page stands still, each column scrolls, and the keyboard reaches it by name.
      await size(1440, 900);
      assert.equal(
        await evaluate('document.documentElement.scrollHeight <= innerHeight'),
        true,
        'the page itself has nothing to scroll',
      );
      await until(`document.querySelectorAll('.board > .col[role=region]').length === 3`, 5000);
      const names = await evaluate(
        `[...document.querySelectorAll('.board > .col')].map((c) => [c.getAttribute('role'), c.getAttribute('aria-label'), c.tabIndex])`,
      );
      assert.equal(new Set(names.map((/** @type {string[]} */ n) => n[1])).size, 3, 'three different names');
      for (const [role, name, tab] of names) assert.deepEqual([role, !!name, tab], ['region', true, 0]);
      // The End key scrolls smoothly: a jump made before it stops gets the rest of that way added to it.
      await evaluate(
        `(() => { const c = document.querySelectorAll('.board > .col')[2]; c.addEventListener('scroll', () => (window.still = false)); c.addEventListener('scrollend', () => (window.still = true)); c.focus(); })()`,
      );
      await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
      await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
      const end = `(() => { const c = document.querySelectorAll('.board > .col')[2]; return window.still && c.scrollTop > 0 && Math.abs(c.scrollHeight - c.clientHeight - c.scrollTop) < 2; })()`;
      await until(end, 5000);
      const clear = `(() => { const last = [...document.querySelectorAll('.board > .col')[2].querySelectorAll('.nerv-panel')].at(-1).getBoundingClientRect(); const chat = document.querySelector('bx-chat-popover button').getBoundingClientRect(); return last.bottom <= chat.top || last.right <= chat.left; })()`;
      assert.equal(await evaluate(clear), true, 'the chat button covers nothing at the end of the column');

      // A tile's link brings its panel into view inside its column.
      await evaluate(`document.querySelectorAll('.board > .col')[2].scrollTop = 0`);
      const usage = `(() => { const c = document.querySelectorAll('.board > .col')[2].getBoundingClientRect(), p = document.getElementById('usage').getBoundingClientRect(); return p.top >= c.top - 1 && p.top < c.bottom - 40; })()`;
      assert.equal(await evaluate(usage), false, 'the usage panel starts out of view');
      await evaluate(`document.querySelector('.glance-tile[data-tile=budget]').click()`);
      await until(usage, 5000);
      assert.equal(await evaluate('scrollY'), 0, 'the page stays where it is');

      // axe in both layouts.
      await evaluate(AXE_SOURCE);
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ]) {
        await size(/** @type {number} */ (w), /** @type {number} */ (h));
        assert.deepEqual((await evaluate(axeRun('nerv-dashboard'))).violations, [], `axe at ${w} px`);
      }
      await size(1440, 900);

      // A theme change moves panels; it does not build them again.
      await evaluate(`(() => {
        const type = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
        type('nerv-comms-panel bx-composer input', 'half a sentence'); type('.so-search', 'Neutral');
        window.kept = ['nerv-needs-panel', 'nerv-sorties-panel', 'nerv-coming-up', 'nerv-comms-panel', 'nerv-bases-panel'].map((s) => document.querySelector(s));
      })()`);
      /** @param {string} theme */
      const pick = (theme) =>
        evaluate(
          `(() => { const s = document.querySelector('nerv-page-header select option[value=eva]').parentElement; s.value = ${JSON.stringify(theme)}; s.dispatchEvent(new Event('change')); })()`,
        );
      const kept = `[window.kept.every((e) => e.isConnected), document.querySelector('nerv-comms-panel bx-composer input').value, document.querySelector('.so-search').value]`;
      await pick('simple');
      await until(`!document.querySelector('nerv-dashboard.eva-old')`, 5000);
      assert.deepEqual(await evaluate(kept), [true, 'half a sentence', 'Neutral'], 'Simple keeps what is typed');
      // Simple: one column, in its own order, and the code in that order.
      const tags = `[...document.querySelectorAll('.board .nerv-panel[id]')].map((p) => p.id)`;
      const simple = await evaluate(tags);
      const order = [
        'sorties',
        'needs',
        'detail',
        'next',
        'comms',
        'away',
        'health',
        'settings',
        'usage',
        'pilots',
        'tools',
        'skills',
        'lilith',
        'bases',
      ];
      assert.deepEqual(
        simple.filter((/** @type {string} */ i) => order.includes(i)),
        order,
        'Simple’s own order',
      );
      assert.equal(
        await evaluate(
          `[...document.querySelectorAll('.board > .col')].every((c) => getComputedStyle(c).display === 'contents' && !c.hasAttribute('role') && !c.hasAttribute('tabindex'))`,
        ),
        true,
        'Simple has no columns',
      );
      await pick('eva');
      await until(`!!document.querySelector('nerv-dashboard.eva-old')`, 5000);
      assert.deepEqual(await evaluate(kept), [true, 'half a sentence', 'Neutral'], 'Eva keeps it too');
      assert.deepEqual(await evaluate(ids), cols, 'and has its columns again');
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
