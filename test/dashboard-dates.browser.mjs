// @ts-check
// F-166-T19: the old dashboard (plain scripts in web/public/dashboard) writes dates as the rest of NERV does, through
// the one formatter (src/dates.ts, built into dates.js by `npm run build`, run it first): the clock's day reads
// "6 Dec", the year only when not this year, the whole date on hover. The old dashboard is English only; the service
// language changes nothing there. Axe on the clock. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { formatDate } from '../src/dates.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the old dashboard's dates come from NERV's one formatter (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-old-dates-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    Object.assign(store, {
      modelUsage: async (/** @type {number} */ before, /** @type {number} */ limit) => store.usage.page(before, limit),
      lilith: { list: async () => store.memory.list(), episodes: async () => store.memory.episodes() },
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/dashboard/#code=' + login.code });
        await until(`!!document.getElementById('clock-date')?.textContent`, 30000);
        assert.equal(
          await evaluate(`typeof window.nervDates?.formatDate`),
          'function',
          'dates.js is served and loaded',
        );
        // The title carries the minute: format the time just before and just after reading it, so a read across a
        // minute boundary matches one of them (the test once computed 21:18 for a page showing 21:17).
        const zoneNow = await evaluate(`Intl.DateTimeFormat().resolvedOptions().timeZone`);
        const before = formatDate(new Date().toISOString(), 'en', { timeZone: zoneNow });
        const [text, title, zone] = await evaluate(
          `[document.getElementById('clock-date').textContent, document.getElementById('clock-date').title, Intl.DateTimeFormat().resolvedOptions().timeZone]`,
        );
        const today = formatDate(new Date().toISOString(), 'en', { timeZone: zone });
        assert.ok([before.short, today.short].map((d) => d + ' · ' + zone).includes(text), text);
        assert.ok([before.full, today.full].includes(title), title);
        assert.match(text, /^\d{1,2} [A-Z][a-z]{2} · /, 'no ISO day');
        // the same formatter in the page: a day of another year carries its year
        assert.equal(
          await evaluate(`window.nervDates.formatDate('2025-11-25', 'en', { now: new Date('2026-12-06') }).short`),
          '25 Nov 2025',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('#clock-date')), { violations: [], undecided: [] }, 'axe on the clock');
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
}
