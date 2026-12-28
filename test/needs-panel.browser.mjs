// @ts-check
// F-130-T05: Misato's apartment and the at-a-glance strip on /full, end to end in Chrome against the real service
// (makeServer over an in-memory store) and the production build (run `npm run build` first): the service's cards
// show with their action, Sync Ratio and votes; two facts of one sortie make one memory card; Approve once and the
// keys (a or r pressed twice) decide through POST /api/approvals/:id; the strip counts them; Italian and English;
// axe clean in every theme and mode; no sideways scroll at 390 px; the old panel links here. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { homeService } from './fixtures/home.mjs';
import { AXE_SOURCE, axeRun, SEPHIROT_TEXT } from './fixtures/axe.mjs';

const WORDS = {
  en: { title: "Misato's apartment · needs you", approve: 'Approve once', remember: 'Remember these facts?' },
  it: {
    title: 'Appartamento di Misato · serve a te',
    approve: 'Approva una volta',
    remember: 'Ricordare questi fatti?',
  },
};

/** The header selects, in order: language, theme, mode, colour. */
async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

async function press(page, key) {
  const code = 'Key' + key.toUpperCase();
  const keyCode = key.toUpperCase().charCodeAt(0);
  await page('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: key, windowsVirtualKeyCode: keyCode });
  await page('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
}

test('F-130-T05: the old needs panel links to the new one', () => {
  const html = readFileSync('web/public/dashboard/index.html', 'utf8');
  assert.match(html, /<a class="small" href="\/full#needs" id="needs-moved"[^>]*>Now in the new dashboard<\/a>/);
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T05 join: Misato's apartment decides the service's cards (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-needs-web-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:');
      Object.assign(store, { setLanguage: async (/** @type {string} */ l) => ({ language: l }) });
      const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
      store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
      store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada reads maps' }, stage: 'prototype' });
      const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
      store.runAction(errand, {
        tool: 'reminders.add',
        args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
        stage: 'prototype',
      });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-needs-panel')`;
      const tile = (key) => `document.querySelector('nerv-dashboard [data-tile="${key}"] bx-stat')`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/full#code=' + login.code });
          await until(`${panel}?.querySelectorAll('[data-card]').length === 2`, 30000);
          if (language === 'it') await choose(evaluate, 0, 'it');
          await until(`${panel}.querySelector('h2')?.textContent.trim() === ${JSON.stringify(w.title)}`, 10000);
          assert.deepEqual(
            await evaluate(`[...${panel}.querySelectorAll('[data-card] .nd-what')].map((b) => b.textContent.trim())`),
            [w.remember, 'reminders.add'],
          );
          assert.match(await evaluate(`${panel}.querySelectorAll('[data-card]')[1].textContent`), /60%/);
          assert.match(await evaluate(`${tile('needs')}.textContent`), /3/);

          await evaluate(AXE_SOURCE);
          for (const theme of ['simple', 'eva'])
            for (const mode of ['dark', 'light']) {
              await choose(evaluate, 1, theme);
              await choose(evaluate, 2, mode);
              assert.deepEqual(
                await evaluate(axeRun('nerv-dashboard', SEPHIROT_TEXT)),
                { violations: [], undecided: [] },
                `axe ${theme} · ${mode}`,
              );
            }

          // Approve once on the reminder card: the service runs it, the card goes, the strip counts two.
          await evaluate(
            `[...${panel}.querySelectorAll('[data-card]')[1].querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(w.approve)}).click()`,
          );
          await until(`${panel}.querySelectorAll('[data-card]').length === 1`, 15000);
          await until(`${tile('needs')}.querySelector('strong')?.textContent.trim() === '2'`, 15000);
          assert.equal((await store.approvals(20)).length, 2);

          // B-599: right after a decision, and while the cards have just moved, no key counts.
          await until(`!${panel}.querySelector('[aria-keyshortcuts=r]').disabled`, 10000);
          await new Promise((done) => setTimeout(done, 1000));
          // r twice on the focused memory card removes both facts.
          await evaluate(`${panel}.querySelector('[data-card]').focus()`);
          await press(page, 'r');
          await until(`!!${panel}.querySelector('.nd-armed')`, 5000);
          await press(page, 'r');
          await until(`${panel}.querySelectorAll('[data-card]').length === 0`, 15000);
          assert.equal((await store.approvals(20)).length, 0, 'both facts were decided by the service');

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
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
}

test('F-130-T33: a card that ran out cannot be approved on the dashboard either', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
    store.runAction(errand, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Page.addScriptToEvaluateOnNewDocument', {
        source: `{ const Real = Date; window.__ahead = 0; window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + window.__ahead); } static now() { return Real.now() + window.__ahead; } }; }`,
      });
      await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
      const approve = `document.querySelector('nerv-needs-panel [data-card] .nerv-act.primary button')`;
      await until(`${approve}?.disabled === false`, 30000);
      await evaluate(`window.__ahead = 2 * 3600_000`);
      await until(`${approve}?.disabled === true`, 5000);
      // The key says so in place of arming a press the service would refuse.
      await evaluate(`document.querySelector('nerv-needs-panel [data-card]').focus()`);
      await press(page, 'a');
      await until(`document.querySelector('nerv-needs-panel').textContent.includes('This card had expired')`, 5000);
      assert.equal(await evaluate(`!!document.querySelector('nerv-needs-panel .nd-armed')`), false);
      assert.deepEqual(errors, [], 'no page errors');
    });
  }),
);
