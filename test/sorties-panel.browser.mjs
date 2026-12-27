// @ts-check
// F-130-T06: the sorties list and Misato's plan on /full, end to end in Chrome against the real service (makeServer
// over an in-memory store) and the production build (run `npm run build` first): the newest 20 from the feed, a
// filter, a search that finds an older sortie in all history, Load older sorties, and a picked sortie's plan and
// ballot; Italian and English; axe clean in every theme and mode; no sideways scroll at 390 px. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, SEPHIROT_TEXT } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    problems: 'Problems',
    all: 'All',
    done: 'Done',
    showAll: 'Show all',
    older: 'Load older sorties',
    plan: 'Misato plan · current action',
  },
  it: {
    problems: 'Problemi',
    all: 'Tutte',
    done: 'Fatte',
    showAll: 'Mostra tutte',
    older: 'Carica sortite più vecchie',
    plan: 'Piano di Misato · azione corrente',
  },
};

/** The header selects, in order: language, theme, mode, colour. */
async function choose(evaluate, index, value) {
  await evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );
  await new Promise((done) => setTimeout(done, 100));
}

test('F-130-T06: the old Sorties and plan panels link to the new ones', () => {
  const html = readFileSync('web/public/dashboard/index.html', 'utf8');
  assert.match(html, /<a class="small" href="\/full#sorties" id="sorties-moved"[^>]*>Now in the new dashboard<\/a>/);
  assert.match(html, /<a class="small" href="\/full#detail" id="detail-moved"[^>]*>Now in the new dashboard<\/a>/);
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `F-130-T06 join: the sorties list filters, searches, pages and opens a plan (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-sorties-web-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const store = new Store(':memory:');
      Object.assign(store, { setLanguage: async (/** @type {string} */ l) => ({ language: l }) });
      const ids = [];
      for (let i = 0; i < 23; i++) {
        ids.push(store.ledger.openSortie('owner', i === 0 ? 'Neutral kite errand' : `Neutral sortie ${i}`, 'trusted'));
        await new Promise((done) => setTimeout(done, 2));
      }
      store.ledger.close(ids[21], 'failed');
      store.runAction(ids[22], {
        tool: 'reminders.add',
        args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
        stage: 'prototype',
      });
      // F-130-T42: one came from Telegram, was answered, and Misato thinks for it.
      store.ledger.note(ids[20], 'misato.request', { text: 'Neutral sortie 20', conversation: 'telegram:4242' });
      store.ledger.note(ids[20], /** @type {any} */ ('misato.reply'), { text: 'First line\nNeutral last line' });
      const thinking = {
        id: 't1',
        pilot: 'Misato',
        role: 'planner',
        model: 'neutral-model',
        sortieId: ids[20],
        startedAt: new Date().toISOString(),
      };
      Object.assign(store, { thinking: async () => [thinking] });
      const token = 'q'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const panel = `document.querySelector('nerv-sorties-panel')`;
      const rows = `${panel}.querySelectorAll('[data-key]').length`;
      const button = (text) =>
        `[...${panel}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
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
          await until(`${rows} === 20`, 30000);
          if (language === 'it') await choose(evaluate, 0, 'it');
          await until(`!!${button(w.problems)}`, 10000);

          await evaluate(`${button(w.problems)}.click()`);
          await until(`${rows} === 1`, 5000);
          assert.equal(await evaluate(`${panel}.querySelector('[data-key]').dataset.key`), ids[21]);
          await evaluate(`${button(w.all)}.click()`);
          await until(`${rows} === 20`, 5000);

          // F-130-T42: the row's origin, start time, who thinks and the reply; the pattern of a voted action.
          const told = `${panel}.querySelector('[data-key="${ids[20]}"]').textContent`;
          await until(`/Telegram · \\d\\d:\\d\\d[^]*neutral-model[^]*Neutral last line/.test(${told})`, 10000);
          assert.ok(await evaluate(`!!${panel}.querySelector('[data-key="${ids[22]}"] [data-pattern]')`));
          await evaluate(`${button(w.done)}.click()`);
          await until(`${rows} === 0`, 5000);
          await evaluate(`${button(w.showAll)}.click()`);
          await until(`${rows} === 20`, 5000);

          // Search: the oldest sortie is not loaded; the service finds it in all history. Esc clears the box.
          await evaluate(
            `(() => { const q = ${panel}.querySelector('input[type=search]'); q.value = 'kite'; q.dispatchEvent(new Event('input')); })()`,
          );
          await until(`${rows} === 1 && ${panel}.querySelector('[data-key]').dataset.key === '${ids[0]}'`, 10000);
          assert.equal(await evaluate(`${panel}.querySelector('mark').textContent`), 'kite');
          for (const id of ['cm-find', 'li-find'])
            assert.match(await evaluate(`document.querySelector('[data-testid=${id}]').textContent`), /“kite”/);
          await evaluate(
            `${panel}.querySelector('input[type=search]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`,
          );
          await until(`${rows} >= 20 && ${panel}.querySelector('input[type=search]').value === ''`, 5000);

          await evaluate(`${button(w.older)}.click()`);
          await until(`${rows} === 23`, 10000);
          await until(`!${button(w.older)}`, 5000);

          // Pick the sortie that waits: its plan and ballot show in the detail.
          await evaluate(`${panel}.querySelector('[data-key="${ids[22]}"] button').click()`);
          const detail = `document.querySelector('nerv-sortie-detail')`;
          await until(`${detail}.querySelectorAll('[data-action]').length === 1`, 10000);
          assert.equal(await evaluate(`${detail}.querySelector('h2').textContent.trim()`), w.plan);
          assert.match(await evaluate(`${detail}.textContent`), /reminders\.add[\s\S]*60%/);
          assert.equal(
            await evaluate(`${panel}.querySelector('[data-key="${ids[22]}"] button').getAttribute('aria-pressed')`),
            'true',
          );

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
