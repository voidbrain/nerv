// @ts-check
// F-185-T19: the River draws where a skipped step went. In the past band a skipped step shows ↷ with its reason (for
// screen readers too) and a "to" link to the batch that took it; in that batch the step says "from" the past batch, and
// its card says why it was skipped there. Each link selects the other batch. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs: queue A's store batch 1 holds F-001-T01 to T10). Italian and English; axe clean. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    skipped: /F-001-T05: skipped, waits on a design/,
    to: 'to A·1',
    from: 'skipped in A·0',
    why: /waits on a design/,
  },
  it: {
    skipped: /F-001-T05: saltato, waits on a design/,
    to: 'in A·1',
    from: 'saltato in A·0',
    why: /waits on a design/,
  },
};

/** Queue A's batch before its store batch: T05 skipped there, then taken by batch 1; T90 done. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  return [
    {
      queue: 1,
      batch: 0,
      frozen: at(400),
      ended: at(230),
      steps: [
        { step: 'alpha:F-001-T90', state: 'done', pr: null, note: null, updated: at(240) },
        { step: 'alpha:F-001-T05', state: 'skipped', pr: null, note: 'waits on a design', updated: at(235) },
      ],
    },
  ];
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River links a skipped step to the batch that carried it (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK, past });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        // Stacked (the default), the carried step's card in queue A's running batch says from where and why.
        const now = `${river}.querySelector('[data-batch-id="q1-b1"]')`;
        await until(`!!${now}`, 10000);
        const text = (/** @type {string} */ el) => evaluate(`${el}.textContent.replace(/\\s+/g, ' ')`);
        // The store's batches arrive after the first draw: wait for queue A's kept batch.
        await until(`/3\\/10/.test(${now}.textContent)`, 10000);
        // B-435-T02 (owner 2026-12-17, "from b-17 what?"): the card and the link say where it was skipped.
        assert.match(await text(now), new RegExp(`${w.from}: ${w.why.source}`));
        // Folded, each step is an icon: the skipped one ↷ with its reason, both linked to the other batch.
        await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack')[0].click()`);
        const old = `${river}.querySelector('[data-zone="past"] [data-batch-id="q1-p0"]')`;
        await until(`!!${old}?.querySelector('li[data-state="skipped"]')`, 10000);
        const skipped = `${old}.querySelector('li[data-state="skipped"]')`;
        assert.match(await text(skipped), /↷/);
        assert.match(await evaluate(`${skipped}.querySelector('.bx-bb-sr').textContent`), w.skipped);
        assert.equal(await evaluate(`${skipped}.querySelector('button').textContent.trim()`), w.to);
        const carried = `[...${now}.querySelectorAll('li')].find((li) => li.querySelector('button'))`;
        assert.equal(await evaluate(`${carried}.querySelector('button').textContent.trim()`), w.from);
        // Each link selects the other batch.
        await evaluate(`${skipped}.querySelector('button').click()`);
        await until(`${now}.getAttribute('data-link') === 'selected'`, 5000);
        await evaluate(`${carried}.querySelector('button').click()`);
        await until(`${old}.getAttribute('data-link') === 'selected'`, 5000);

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
