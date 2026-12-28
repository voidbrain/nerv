// @ts-check
// F-257-T02: a failed sortie is sent again from its plan on /full, across the real service (makeServer over an in-memory
// store) and the production build (run `npm run build` first): the button is there only on a sortie that can be sent
// again; a press sends it once and shows the new attempt, which waits on its own card; a refusal is said. English and
// Italian, axe clean in every theme and mode, 390 px. Neutral invented data, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OWNER_SOURCE, settledOutcome, Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    button: 'Retry request',
    sent: /^Sent again as S-[0-9A-F]{4}, attempt 2\. It waits for your approval\.$/,
    refused: 'Not sent again: Neutral refusal.',
  },
  it: {
    button: 'Ripeti la richiesta',
    sent: /^Inviata di nuovo come S-[0-9A-F]{4}, tentativo 2\. Aspetta la tua approvazione\.$/,
    refused: 'Non inviata di nuovo: Neutral refusal.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-257-T02: a failed sortie is sent again from its plan (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-retry-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    Object.assign(store, {
      setLanguage: async (/** @type {string} */ l) => ({ language: l }),
      gmail: { send: () => Promise.reject(new Error('Neutral failure.')) },
    });
    const failed = store.ledger.openSortie(OWNER_SOURCE, 'Neutral failed mail', 'trusted');
    const args = { to: 'someone@example.test', subject: 'Neutral', body: 'Neutral.' };
    const first = store.runAction(failed, { tool: 'gmail.send', args, stage: 'production' });
    await settledOutcome(store.decide(/** @type {string} */ (first.approvalId), 'approve', 'owner'));
    const running = store.ledger.openSortie('misato', 'Neutral running', 'trusted');
    store.runAction(running, { tool: 'reminders.list', args: {}, stage: 'production' });
    const done = store.ledger.openSortie('misato', 'Neutral done', 'trusted');
    store.runAction(done, { tool: 'reminders.list', args: {}, stage: 'production' });
    store.ledger.close(done, 'done');
    const retry = store.retrySortie.bind(store);
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const w = WORDS[language];
    const plan = `document.querySelector('nerv-sortie-detail')`;
    const button = `${plan}.querySelector('[data-testid=sd-again] button')`;
    const note = `${plan}.querySelector('[data-testid=sd-spear-note]')?.textContent.trim()`;
    const row = (/** @type {string} */ id) => `document.querySelector('nerv-sorties-panel [data-key="${id}"] button')`;
    const count = () => Number(store.db.prepare('SELECT count(*) AS n FROM sorties').get()?.n);
    try {
      assert.equal(store.db.prepare('SELECT status FROM sorties WHERE id=?').get(failed)?.status, 'failed');
      await browser(async ({ page, evaluate, until, errors }) => {
        const { code } = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        // A press on the row that is shown closes it, and the page shows an open sortie by itself.
        const pick = (/** @type {string} */ id) =>
          evaluate(`(() => { const b = ${row(id)}; if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
        await page('Page.navigate', { url: origin + '/full#code=' + code });
        await until(`document.querySelectorAll('nerv-sorties-panel [data-key]').length === 3`, 30000);
        if (language === 'it')
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[0]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
          );

        for (const id of [running, done]) {
          await pick(id);
          await until(
            `${row(id)}.getAttribute('aria-pressed') === 'true' && ${plan}.textContent.includes('reminders.list')`,
            10000,
          );
          assert.equal(await evaluate(`!!${button}`), false, 'only a failed sortie is sent again');
        }

        await pick(failed);
        await until(`${button}?.textContent.trim() === ${JSON.stringify(w.button)}`, 10000);
        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await evaluate(
              `(() => { const s = document.querySelectorAll('nerv-dashboard select'); for (const [i, v] of [[1, '${theme}'], [2, '${mode}']]) { s[i].value = v; s[i].dispatchEvent(new Event('change')); } })()`,
            );
            await new Promise((r) => setTimeout(r, 200));
            assert.deepEqual(
              await evaluate(axeRun('nerv-sortie-detail')),
              { violations: [], undecided: [] },
              `axe ${theme} · ${mode}`,
            );
          }

        // A refusal is said, and the button stays.
        Object.assign(store, { retrySortie: () => Promise.reject(new Error('Neutral refusal.')) });
        await evaluate(`${button}.click()`);
        await until(`${note} === ${JSON.stringify(w.refused)}`, 5000);
        assert.equal(await evaluate(`!!${button}`), true);

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        assert.ok(await evaluate('document.documentElement.scrollWidth <= 390'), 'no sideways scroll at 390 px');

        // One press sends it once: the button waits meanwhile, and the new attempt is shown.
        /** @type {(value?: unknown) => void} */
        let go = () => {};
        const held = new Promise((r) => (go = r));
        Object.assign(store, { retrySortie: async (/** @type {string} */ id) => (await held, retry(id)) });
        const before = count();
        await evaluate(`${button}.click()`);
        await until(
          `${button}.getAttribute('aria-busy') === 'true' || ${button}.getAttribute('aria-disabled') === 'true' || ${button}.disabled`,
          5000,
        );
        await evaluate(`${button}.click()`);
        go();
        await until(`/S-[0-9A-F]{4}, (attempt|tentativo) 2/.test(${note} ?? '')`, 10000);
        assert.match(await evaluate(note), w.sent);
        assert.equal(count(), before + 1, 'sent once');
        const card = store.approvals()[0]?.card;
        assert.equal(card?.tool, 'gmail.send', 'it waits on a card of its own');
        assert.notEqual(card?.sortieId, failed);
        await until(`${row(String(card?.sortieId))}?.getAttribute('aria-pressed') === 'true'`, 10000);
        assert.equal(await evaluate(`!!${button}`), false, 'the new attempt has not failed');
        await until(`document.activeElement?.getAttribute('data-testid') === 'sd-spear-note'`, 5000);

        await pick(failed);
        await until(
          `${row(failed)}.getAttribute('aria-pressed') === 'true' && ${plan}.textContent.includes('gmail.send')`,
          10000,
        );
        await until(`!${button}`, 10000);
        assert.deepEqual(errors, []);
      });
    } finally {
      await new Promise((r) => {
        server.close(() => r(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
