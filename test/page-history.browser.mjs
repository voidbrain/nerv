// @ts-check
// F-174-T96: the browser's Back and Forward over NERV's pages, in Chrome (run `npm run build` first): each step goes to
// the page it went to before, also after a filter in the address, an unknown address, a reload and a fresh load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';

test('Back and Forward go through the pages as they were visited', { timeout: 120000 }, () =>
  homeService(async ({ origin, code }) => {
    await browser(async ({ page, evaluate, until, errors }) => {
      const PAGES = /** @type {const} */ ({
        '/': 'nerv-home',
        '/full#health': 'nerv-page-header a[href="/workshop"]',
        '/workshop': 'nerv-page-header a[href="/coding"]',
        '/coding': '[data-testid="cj-all"]',
        '/coding/jobs?q=week': 'nerv-jobs-list',
        '/apps': 'nerv-page-header a[href="/workshop"]',
        '/gauntlet': 'nerv-page-header a[href="/workshop"]',
      });
      const here = 'location.pathname + location.search + location.hash';
      const on = (/** @type {keyof typeof PAGES} */ url) =>
        until(`${here} === '${url}' && !!document.querySelector('${PAGES[url]}')`, 20000);
      const link = (/** @type {string} */ selector) =>
        until(`(() => { const a = document.querySelector('${selector}'); a?.click(); return !!a; })()`, 20000);
      const go = (/** @type {number} */ by) => evaluate(`history.go(${by})`);

      await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
      await on('/');
      await link('nerv-home a[href="/full#health"]');
      await on('/full#health');
      await link('nerv-page-header a[href="/workshop"]');
      await on('/workshop');
      await link('nerv-page-header a[href="/coding"]');
      await on('/coding');
      await link('[data-testid="cj-all"]');
      await until(`location.pathname === '/coding/jobs' && !!document.querySelector('nerv-jobs-list')`, 20000);
      // A filter changes the address of the page it is on, and adds no page.
      const before = await evaluate('history.length');
      await until(
        `(() => { const e = document.querySelector('nerv-jobs-list input[type="search"], nerv-jobs-list input'); if (!e) return false; e.value = 'week'; e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`,
        20000,
      );
      await on('/coding/jobs?q=week');
      assert.equal(await evaluate('history.length'), before);
      await link('nerv-page-header a[href="/apps"]');
      await on('/apps');

      // Back over each of them, one by one, then forward again.
      for (const url of /** @type {const} */ (['/coding/jobs?q=week', '/coding', '/workshop', '/full#health', '/'])) {
        await go(-1);
        await on(url);
      }
      // Two at once: the page of the second.
      await evaluate('history.forward(); setTimeout(() => history.forward(), 20)');
      await on('/workshop');

      // A reload in the middle keeps both ways.
      await page('Page.reload', {});
      await until(`document.readyState === 'complete'`, 20000);
      await on('/workshop');
      await go(1);
      await on('/coding');
      await go(-2);
      await on('/full#health');
      await go(1);
      await on('/workshop');

      // So does a page loaded afresh, and an address NERV does not know, which opens Home.
      await page('Page.navigate', { url: origin + '/gauntlet' });
      await on('/gauntlet');
      await link('nerv-page-header a[href="/coding"]');
      await on('/coding');
      await page('Page.navigate', { url: origin + '/nowhere' });
      await on('/');
      for (const url of /** @type {const} */ (['/coding', '/gauntlet', '/workshop'])) {
        await go(-1);
        await on(url);
      }
      assert.deepEqual(errors, []);
    });
  }),
);
