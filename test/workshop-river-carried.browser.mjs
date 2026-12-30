// @ts-check
// F-185-T19: the River draws where a skipped step went. In the past band a skipped step's tick shows ↷ and names its
// reason and the batch that took it; in that batch the step's tick names the past batch, and its card says why it was
// skipped there. Since 🧱 Bricks 0.36.0 (B-074-T01) the tick is the link: it opens the step. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs: queue A's store batch 1 holds F-001-T01 to T10). Italian and English; axe clean. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    skipped: /F-001-T05: skipped, waits on a design/,
    to: 'carried to Q-01·1',
    from: 'carried from Q-01·0',
    card: 'skipped in Q-01·0',
    why: /waits on a design/,
  },
  it: {
    skipped: /F-001-T05: saltato, waits on a design/,
    to: 'portato a Q-01·1',
    from: 'portato da Q-01·0',
    card: 'saltato in Q-01·0',
    why: /waits on a design/,
  },
};

/** Q-01's batch before its store batch: T05 skipped there, then taken by batch 1; T90 done. */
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
        // Stacked, the carried step's card in queue A's running batch says from where and why.
        const now = `${river}.querySelector('[data-batch-id="q1-b1"]')`;
        await until(`!!${now}`, 10000);
        const text = (/** @type {string} */ el) => evaluate(`${el}.textContent.replace(/\\s+/g, ' ')`);
        // The store's batches arrive after the first draw: wait for queue A's kept batch.
        await until(`/3\\/10/.test(${now}.textContent)`, 10000);
        await stackAll({ evaluate, until });
        // B-435-T02 (owner 2026-12-17, "from b-17 what?"): the card says where it was skipped.
        assert.match(await text(now), new RegExp(`${w.card}: ${w.why.source}`));
        // Folded, each step is a tick (🧱 Bricks 0.36.0, B-074-T01): the skipped one ↷, its name and title saying
        // why and where it went; the carried one says where it was carried from (B-513). A tick opens its step.
        await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack-toggle').click()`);
        const old = `${river}.querySelector('[data-zone="past"] [data-batch-id="q1-p0"]')`;
        await until(`!!${old}?.querySelector('li[data-state="skipped"]')`, 10000);
        const skipped = `${old}.querySelector('li[data-state="skipped"] .bx-bb-tick')`;
        assert.match(await text(skipped), /↷/);
        const skippedName = await evaluate(`${skipped}.getAttribute('aria-label')`);
        assert.match(skippedName, w.skipped);
        assert.ok(skippedName.endsWith(`, ${w.to}`), skippedName);
        assert.equal(await evaluate(`${skipped}.getAttribute('title')`), skippedName);
        const carried = `[...${now}.querySelectorAll('.bx-bb-tick')].find((t) => /F-001-T05/.test(t.getAttribute('aria-label')))`;
        const carriedName = await evaluate(`${carried}.getAttribute('aria-label')`);
        assert.ok(carriedName.endsWith(`, ${w.from}`), carriedName);
        await evaluate(`${carried}.click()`);
        await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Invented step 5'`, 5000);
        // F-261-T02 (deliberate change): beside the River the step is a panel of the dock, with the dock's Close.
        await evaluate(`document.querySelector('[data-panel="step"] .bx-dock-bar > bx-icon-button button').click()`);
        await until(`!document.querySelector('#wg-panel-title')`, 5000);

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
