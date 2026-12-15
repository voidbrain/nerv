// @ts-check
// F-191-T10 (docs/design/F-191-T02.md, build part 6; owner 2026-12-09 "swipe", kept 2026-12-11 with a tap on Approve
// as the other way): on a phone the Land card is confirmed by 🧱 Bricks bx-swipe-confirm, whose button beside the track
// is the tap; on a wide screen it keeps Approve once. In Chrome (run `npm run build` first) at 390 px and 1440 px;
// Italian and English; axe clean. Neutral invented data.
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
  en: { land: 'Land #12', hint: 'Swipe to land', approve: 'Approve once' },
  it: { land: 'Integra #12', hint: 'Scorri per integrare', approve: 'Approva una volta' },
};
const shown = (sel) =>
  `(() => { const e = document.querySelector('${sel}'); return !!e && e.getClientRects().length > 0; })()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-191-T10: the Land card swipes on a phone (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-land-swipe-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    Object.assign(store, { setLanguage: async (/** @type {string} */ l) => ({ language: l }) });
    const sortie = store.ledger.openSortie('owner', 'Land alpha#12', 'trusted');
    store.runAction(sortie, {
      tool: 'github.land_pr',
      args: { repo: 'alpha', pr: 12, head: 'c'.repeat(40) },
      stage: 'production',
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const card = `nerv-needs-panel [data-card]`;
    const approve = `[...document.querySelectorAll('${card} button')].find((b) => b.textContent.trim() === ${JSON.stringify(WORDS[language].approve)})`;
    const w = WORDS[language];
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`document.querySelectorAll('${card}').length === 1`, 30000);
        if (language === 'it')
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[0]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
          );
        // Wide: Approve once, no swipe.
        await until(`!!(${approve}) && (${approve}).getClientRects().length > 0`, 10000);
        assert.equal(await evaluate(shown(`${card} bx-swipe-confirm`)), false, 'no swipe on a wide screen');

        // Phone: the swipe, named "Land #12", with its hint; Approve once gives way to its button.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(shown(`${card} bx-swipe-confirm`), 10000);
        assert.equal(await evaluate(`!!(${approve}) && (${approve}).getClientRects().length > 0`), false);
        assert.equal(
          await evaluate(`document.querySelector('${card} bx-swipe-confirm button').textContent.trim()`),
          w.land,
        );
        assert.match(
          String(await evaluate(`document.querySelector('${card} bx-swipe-confirm').textContent`)),
          new RegExp(w.hint),
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-dashboard')), { violations: [], undecided: [] }, 'axe at 390 px');
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`));

        // The tap: the card is approved and goes.
        await evaluate(`document.querySelector('${card} bx-swipe-confirm button').click()`);
        await until(`document.querySelectorAll('${card}').length === 0`, 15000);
        assert.equal((await store.approvals(20)).length, 0, 'the service decided the card');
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
