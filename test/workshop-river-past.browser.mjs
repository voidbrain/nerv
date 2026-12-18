// @ts-check
// F-181-T31: the River's past draws each finished batch of NERV's queue store under the landed train that carried its
// PRs (🧱 Bricks RiverBatch train): opening the train's row shows its PRs and its batches in their queue columns; a
// batch whose PRs are in no train stays in the past on its own. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs, train #71 landed with PRs 66 and 68). Italian and English; axe clean with the train
// open. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: { done: /2\/2 done|2 done/ },
  it: { done: /2\/2 fatti|2 fatti/ },
};

/** Two finished batches: queue A's 12th carried by train #71 (PRs 66 and 68), queue B's 6th by no train. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const step = (/** @type {number} */ n, /** @type {number} */ pr) => ({
    step: `alpha:F-001-T${String(n).padStart(2, '0')}`,
    state: 'done',
    pr,
    note: null,
    updated: at(240),
  });
  return [
    { queue: 1, batch: 12, frozen: at(400), ended: at(230), steps: [step(91, 66), step(92, 68)] },
    { queue: 2, batch: 6, frozen: at(300), ended: at(200), steps: [step(93, 99), step(94, 99)] },
  ];
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's past draws each finished batch under its train (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK, past });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        await until(`!!${river}.querySelector('[data-train-id="alpha#71"] .bx-rv-past-row')`, 10000);
        const train = `${river}.querySelector('[data-train-id="alpha#71"]')`;
        // Folded, the train is one row; opened, it shows its PRs and the batch it carried, in queue A's column.
        assert.equal(await evaluate(`${train}.querySelectorAll('[data-batch-id]').length`), 0);
        await evaluate(`${train}.querySelector('.bx-rv-past-row').click()`);
        await until(`!!${train}.querySelector('[data-batch-id="q1-p12"]')`, 5000);
        const band = `${train}.querySelector('[data-batch-id="q1-p12"]')`;
        assert.match(await evaluate(`${band}.textContent.replace(/\\s+/g, ' ')`), /A·12/);
        assert.match(await evaluate(`${band}.textContent.replace(/\\s+/g, ' ')`), w.done);
        assert.equal(
          await evaluate(`[...${band}.closest('.bx-rv-cols').children].indexOf(${band}.closest('.bx-rv-col'))`),
          0,
          "in queue A's column",
        );
        // Queue B's batch went in no train: it stays in the past, under no train.
        const alone = `${river}.querySelector('[data-zone="past"] [data-batch-id="q2-p6"]')`;
        assert.equal(await evaluate(`!!${alone}`), true);
        assert.equal(await evaluate(`!!${alone}.closest('[data-train-id]')`), false);
        assert.match(await evaluate(`${alone}.textContent.replace(/\\s+/g, ' ')`), /B·6/);

        // The train's panel took focus on its close button, whose tooltip covers the facts below it and leaves their
        // colour undecided: measure with the tooltip gone, as it is once focus moves on.
        await evaluate(`document.activeElement?.blur()`);
        await new Promise((done) => setTimeout(done, 300));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
      });
    } finally {
      fixture.close();
    }
  });
}
