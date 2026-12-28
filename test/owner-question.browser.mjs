// @ts-check
// F-193-T06: a question NERV asks the owner, in Chrome against the real service and the production build (run
// `npm run build` first): it stands in the chat with Misato with its choices, Needs you leads to it, and it goes once it
// is answered, here or elsewhere. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { homeService } from './fixtures/home.mjs';
import { planQuestion } from '../src/plan-cards.ts';

const ASKED = `document.querySelectorAll('nerv-owner-questions article').length`;
/** @param {'en' | 'it'} language */
const asked = (language) =>
  planQuestion(
    {
      reason: 'uncertain_effect',
      piece: 'Rename the two neutral <b>lists</b>',
      lastOutput: 'One list renamed.',
      reviewerNotes: '',
      card: false,
    },
    language,
  );

for (const language of /** @type {const} */ (['en', 'it']))
  test(`F-193-T06: a question stands in the chat and is answered there (${language})`, { timeout: 180000 }, () =>
    homeService(async ({ store, origin, code }) => {
      const words = asked(language);
      const first = store.addInboxQuestion(words.message, words.surface);
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.navigate', { url: origin + '/#code=' + (await code()) });
        await until(`${ASKED} === 1`, 30000);
        const text = await evaluate(`document.querySelector('nerv-home-chat nerv-owner-questions').textContent`);
        assert.match(text, /Rename the two neutral <b>lists<\/b>/, 'text, never markup');
        assert.match(text, language === 'it' ? /Riprendi questa parte/ : /Go on with this part/);
        assert.match(text, language === 'it' ? /Invia/ : /Send/);

        // Needs you counts it and leads to it.
        const link = `document.querySelector('nerv-home-needs [data-question] button')`;
        await until(`!!${link}`);
        assert.equal(await evaluate(`document.querySelector('nerv-home-needs .none')`), null);
        await evaluate(`${link}.click()`);
        await until(`document.activeElement?.matches('nerv-owner-questions article')`);

        for (const width of [390, 1280]) {
          await page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), `fits ${width}`);
        }
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-owner-questions')), { violations: [], undecided: [] });

        // A pick and Send: kept as the owner's answer, and the question goes without a reload.
        await evaluate(`document.querySelector('nerv-owner-questions input[type=radio]').click()`);
        await evaluate(
          `[...document.querySelectorAll('nerv-owner-questions button')].find((b) => !b.disabled && /Send|Invia/.test(b.textContent)).click()`,
        );
        await until(`${ASKED} === 0`, 20000);
        const kept = store.inboxPage(0, 20).items.find((/** @type {{ id: string }} */ i) => i.id === first.id);
        assert.deepEqual(kept.answer.answer, { optionIds: ['resume'], other: null });

        // One answered elsewhere, on Telegram, goes by itself.
        const second = store.addInboxQuestion(words.message, words.surface);
        await until(`${ASKED} === 1`, 20000);
        store.inboxAnswer(second.id, { optionIds: ['cancel_run'], other: null });
        await until(`${ASKED} === 0`, 20000);
        await until(`!document.querySelector('nerv-home-needs [data-question]')`);
        assert.deepEqual(errors, [], 'no page errors');
      });
    }, language),
  );

test('F-193-T06: the chat of the full dashboard shows the question too', { timeout: 180000 }, () =>
  homeService(async ({ store, origin, code }) => {
    const words = asked('en');
    store.addInboxQuestion(words.message, words.surface);
    await browser(async ({ page, evaluate, until }) => {
      await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
      await until(
        `!!document.querySelector('nerv-comms-panel nerv-owner-questions article, nerv-comms nerv-owner-questions article')`,
        30000,
      );
      assert.equal(await evaluate(ASKED), 1);
    });
  }),
);
