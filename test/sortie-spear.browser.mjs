// @ts-check
// F-130-T37: one sortie is stopped from its plan on /full, across the real service (makeServer over an in-memory
// store) and the production build (run `npm run build` first): it asks once and Cancel stops nothing; then the card is
// stood down and the plan says what was revoked and what had already happened; a refusal is said; a sortie that ended
// has no button. English and Italian, axe clean in every theme and mode, 390 px. Neutral invented data.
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
  en: {
    stop: 'Spear this sortie',
    ask: /^Stop S-[0-9A-F]{4}\? Unused grants are revoked and waiting cards stood down\. What already ran is not undone\.$/,
    done: /^Stopped: 0 grants revoked, 1 card stood down\. Already done: reminders\.add \(undo: reminders\.cancel\)\.$/,
    refused: 'Not stopped: Neutral refusal.',
    late: /^S-[0-9A-F]{4} had already ended\. Nothing was stopped or changed\.$/,
    far: /1 request for another base is being cancelled; it may still happen there\.$/,
  },
  it: {
    stop: 'Ferma questa sortita',
    ask: /^Fermare S-[0-9A-F]{4}\? I permessi non usati sono revocati e le schede in attesa ritirate\. Ciò che è già stato fatto non si annulla\.$/,
    done: /^Fermata: 0 permessi revocati, 1 scheda ritirata\. Già fatto: reminders\.add \(si annulla con: reminders\.cancel\)\.$/,
    refused: 'Non fermata: Neutral refusal.',
    late: /^S-[0-9A-F]{4} era già finita\. Niente è stato fermato o cambiato\.$/,
    far: /1 richiesta per un’altra base è in annullamento; può ancora avvenire lì\.$/,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`F-130-T37: a sortie is stopped from its plan (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-spear-web-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const store = new Store(':memory:');
    Object.assign(store, { setLanguage: async (/** @type {string} */ l) => ({ language: l }) });
    const reminder = { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' };
    const id = store.ledger.openSortie('misato', 'Neutral errand', 'trusted');
    store.runAction(id, { tool: 'reminders.list', args: {}, stage: 'production' });
    store.runAction(id, { tool: 'reminders.add', args: reminder, stage: 'production' });
    store.runAction(id, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
    const ended = store.ledger.openSortie('misato', 'Neutral ended', 'trusted');
    store.runAction(ended, { tool: 'reminders.list', args: {}, stage: 'production' });
    store.ledger.close(ended, 'done');
    const late = store.ledger.openSortie('misato', 'Neutral late', 'trusted');
    const far = store.ledger.openSortie('misato', 'Neutral far', 'trusted');
    store.queueRemote(far, 'NERV-02', 'reminders.add', reminder);
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const w = WORDS[language];
    const plan = `document.querySelector('nerv-sortie-detail')`;
    const at = (/** @type {string} */ name) =>
      `${plan}.querySelector('[data-testid=${name}] > button, [data-testid=${name}]:not(bx-button)')`;
    const text = (/** @type {string} */ name) => `${at(name)}?.textContent.replace(/\\s+/g, ' ').trim()`;
    const status = () =>
      /** @type {{ status: string }} */ (store.ledger.db.prepare('SELECT status FROM sorties WHERE id=?').get(id))
        .status;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const { code } = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        const pick = async (/** @type {string} */ sortie) => {
          await evaluate(`document.querySelector('nerv-sorties-panel [data-key="${sortie}"] button').click()`);
        };
        await page('Page.navigate', { url: origin + '/full#code=' + code });
        await until(`document.querySelectorAll('nerv-sorties-panel [data-key]').length === 4`, 30000);
        if (language === 'it')
          await evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[0]; s.value = 'it'; s.dispatchEvent(new Event('change')); })()`,
          );

        await pick(ended);
        await until(`${plan}.querySelectorAll('[data-action]').length === 1`, 10000);
        assert.equal(await evaluate(`!!${at('sd-spear')}`), false, 'nothing to stop once it ended');

        await pick(id);
        await until(`${text('sd-spear')} === ${JSON.stringify(w.stop)}`, 10000);
        await evaluate(`${at('sd-spear')}.click()`);
        await until(`!!${at('sd-spear-yes')}`, 5000);
        assert.match(await evaluate(text('sd-spear-ask')), w.ask);
        assert.equal(await evaluate(`document.activeElement === ${at('sd-spear-no')}`), true, 'focus on Cancel');
        await evaluate(AXE_SOURCE);
        for (const theme of ['simple', 'eva'])
          for (const mode of ['dark', 'light']) {
            await evaluate(
              `(() => { const s = document.querySelectorAll('nerv-dashboard select'); for (const [i, v] of [[1, '${theme}'], [2, '${mode}']]) { s[i].value = v; s[i].dispatchEvent(new Event('change')); } })()`,
            );
            await new Promise((done) => setTimeout(done, 200));
            assert.deepEqual(
              await evaluate(axeRun('nerv-sortie-detail')),
              { violations: [], undecided: [] },
              `axe ${theme} · ${mode}`,
            );
          }
        await evaluate(`${at('sd-spear-no')}.click()`);
        await until(`!${at('sd-spear-yes')}`, 5000);
        assert.equal(await evaluate(`document.activeElement === ${at('sd-spear')}`), true, 'focus back on the button');
        assert.equal(status(), 'open', 'Cancel stops nothing');
        assert.equal(store.approvals().length, 1);

        // A refusal is said, and the button stays.
        const spear = store.spear.bind(store);
        Object.assign(store, {
          spear: () => {
            throw new Error('Neutral refusal.');
          },
        });
        await evaluate(`${at('sd-spear')}.click()`);
        await until(`!!${at('sd-spear-yes')}`, 5000);
        await evaluate(`${at('sd-spear-yes')}.click()`);
        await until(`${text('sd-spear-note')} === ${JSON.stringify(w.refused)}`, 5000);
        assert.equal(await evaluate(`!!${at('sd-spear')}`), true);
        Object.assign(store, { spear });

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await evaluate(`${at('sd-spear')}.click()`);
        await until(`!!${at('sd-spear-yes')}`, 5000);
        assert.ok(await evaluate('document.documentElement.scrollWidth <= 390'), 'no sideways scroll at 390 px');
        await evaluate(`${at('sd-spear-yes')}.click()`);
        await until(`/^(Stopped|Fermata)/.test(${text('sd-spear-note')})`, 5000);
        assert.match(await evaluate(text('sd-spear-note')), w.done);
        assert.equal(status(), 'revoked');
        assert.equal(store.approvals().length, 0, 'its card is stood down');
        await until(`!${at('sd-spear')}`, 5000);

        // The words belong to that sortie, not to the next one picked.
        await pick(ended);
        await until(`${plan}.querySelectorAll('[data-action]').length === 1`, 10000);
        assert.equal(await evaluate(`${text('sd-spear-note')} ?? ''`), '');

        // It ended while the question was open: nothing is stopped, and the page says so.
        const press = async () => {
          await until(`!!${at('sd-spear')}`, 10000);
          await evaluate(`${at('sd-spear')}.click()`);
          await until(`!!${at('sd-spear-yes')}`, 5000);
          await evaluate(`${at('sd-spear-yes')}.click()`);
        };
        await pick(late);
        Object.assign(store, {
          spear: (/** @type {string} */ s, /** @type {string} */ reason) => {
            if (s === late) store.ledger.close(late, 'done');
            return spear(s, reason);
          },
        });
        await press();
        await until(`!!${text('sd-spear-note')}`, 5000);
        assert.match(await evaluate(text('sd-spear-note')), w.late);
        assert.equal(store.events(late).filter((e) => e.kind === 'spear').length, 0, 'no stop is written');

        // Work given to another base: it was asked to cancel, and may still happen.
        await pick(far);
        await press();
        await until(`!!${text('sd-spear-note')}`, 5000);
        assert.match(await evaluate(text('sd-spear-note')), w.far);
        assert.equal(store.cancelledWorkerOutbox().length, 1, 'the cancellation is on its way');

        // A question left open is not waiting on the way back.
        const again = store.ledger.openSortie('misato', 'Neutral again', 'trusted');
        await until(`!!document.querySelector('nerv-sorties-panel [data-key="${again}"]')`, 20000);
        await pick(again);
        await until(`!!${at('sd-spear')}`, 10000);
        await evaluate(`${at('sd-spear')}.click()`);
        await until(`!!${at('sd-spear-yes')}`, 5000);
        await pick(ended);
        await until(`!${at('sd-spear-yes')}`, 5000);
        await pick(again);
        await until(`!!${at('sd-spear')} || !!${at('sd-spear-yes')}`, 10000);
        assert.equal(await evaluate(`!!${at('sd-spear-yes')}`), false, 'the question is asked again');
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
