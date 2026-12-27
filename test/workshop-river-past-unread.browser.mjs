// @ts-check
// B-528: a past batch is under "Not in a train" only once the trains were read. While the landing read is pending the
// past says the trains are being read; when it failed, that they could not be read. Italian and English. In Chrome
// (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: { reading: 'Reading the trains…', unread: 'The trains could not be read', loose: 'Not in a train' },
  it: { reading: 'Lettura dei treni…', unread: 'Impossibile leggere i treni', loose: 'Non in un treno' },
};
const river = `document.querySelector('[data-testid="wg-river"]')`;
const loose = `[...${river}.querySelectorAll('.bx-rv-past-loose')].map((e) => e.textContent.trim())`;

/** One finished batch whose PR is in no train. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const step = (/** @type {number} */ n) => ({
    step: `alpha:F-001-T${n}`,
    state: 'done',
    pr: 99,
    note: null,
    updated: at(240),
  });
  return [{ queue: 2, batch: 6, frozen: at(300), ended: at(200), steps: [step(93), step(94)] }];
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(`the past says the trains are being read, or could not be read (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    let answer = () => /** @type {Promise<object | null> | object | null} */ (null);
    const fixture = await riverMock({ language, clock: CLOCK, past, landingRead: () => answer() });
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        // The read is pending: the River draws after its first wait, and the past does not say "Not in a train".
        let go = () => {};
        const held = new Promise((done) => (go = () => done(null)));
        answer = () => held;
        await fixture.open(b);
        await until(`${loose}.length > 0`, 10000);
        assert.deepEqual(await evaluate(`[...new Set(${loose})]`), [w.reading]);
        // It answers: now the batch is in no train.
        go();
        await until(`${loose}.every((x) => x === ${JSON.stringify(w.loose)}) && ${loose}.length > 0`, 10000);
        // The read fails: the past says so, never "Not in a train".
        answer = () => ({ state: 'failed', reason: 'gh failed for alpha: offline' });
        await fixture.open(b);
        await until(`${loose}.length > 0 && ${loose}.every((x) => x === ${JSON.stringify(w.unread)})`, 10000);
      });
    } finally {
      fixture.close();
    }
  });
