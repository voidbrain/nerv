// @ts-check
// F-185-T25: a step's model tier stands in words in its panel (its bars on the cards come with Bricks); on the River the step's card says it and the batch's head names the model it runs on. A step without a tier
// draws nothing new. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const WORDS = {
  en: {
    title: 'Model tier: ',
    small: 'small',
    middle: 'middle',
    strong: 'strong',
    card: 'strong tier',
    second: 'middle tier',
  },
  it: {
    title: 'Livello del modello: ',
    small: 'piccolo',
    middle: 'medio',
    strong: 'forte',
    card: 'livello forte',
    second: 'livello medio',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a step's model tier in the graph and on the River (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({
      language,
      clock: pinClock(),
      tiers: { 5: 'small', 8: 'strong', 12: 'middle' },
    });
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1036,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await fixture.open(b);
        const lead = (/** @type {string} */ batch) =>
          evaluate(`document.querySelector('[data-batch-id="${batch}"] .bx-bb-note-lead')?.textContent.trim() ?? null`);
        assert.equal(await lead('q1-b1'), `${w.card} · claude-opus-5-6`);
        assert.equal(await lead('q2-b1'), `${w.second} · gemini-4-neon-medium`);
        // The whole line fits its band, the model's name with it.
        assert.equal(
          await evaluate(
            `[...document.querySelectorAll('.bx-bb-note-lead')].every((n) => n.scrollWidth <= n.clientWidth)`,
          ),
          true,
        );
        await stackAll(b);
        const cards = await evaluate(
          `[...document.querySelectorAll('[data-batch-id="q1-b1"] bx-step-card')].map((c) => c.querySelector('.bx-sc-row-state')?.textContent.trim() ?? '')`,
        );
        const said = cards.filter((/** @type {string} */ c) => c.includes(w.card));
        assert.equal(said.length, 1, JSON.stringify(cards));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );

        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        const node = (/** @type {number} */ n) =>
          `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T${String(n).padStart(2, '0')}"] .wg-node')`;
        const words = `document.querySelector('[data-testid="wg-tier"]')?.textContent.trim() ?? null`;
        await until(`!!${node(8)}`, 15000);
        for (const [n, word] of /** @type {const} */ ([
          [5, w.small],
          [8, w.strong],
          [12, w.middle],
        ])) {
          await evaluate(`${node(n)}.click()`);
          await until(`${words} === ${JSON.stringify(w.title + word)}`, 5000);
        }
        // A step without a tier says nothing.
        await evaluate(`${node(6)}.click()`);
        await until(`document.querySelector('[data-testid="wg-detail"]')?.textContent.includes('F-001-T06')`, 5000);
        assert.equal(await evaluate(words), null);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-detail"]')), { violations: [], undecided: [] });
        assert.deepEqual(errors, []);
      });
    } finally {
      await fixture.close();
    }
  });
}
