// @ts-check
// F-185-T25: a step's model tier stands as three small bars (Bricks' bx-level-bars) on its card in the graph, the tree and
// the treemap, on the River's card, band and chip, and in the step's panel; the words are beside them, or on hover and for
// screen readers. The band also names the model the batch runs on. A step without a tier draws nothing new. Italian and
// English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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
        /** The bars in what `at` finds: how many are filled and drawn, and their words. */
        const bars = (/** @type {string} */ at) =>
          `[...document.querySelectorAll('${at}')].map((m) => [m.querySelectorAll('rect[data-on]').length, m.querySelectorAll('rect').length, m.title])`;
        const level = (/** @type {string} */ batch) => `[data-batch-id="${batch}"] .bx-bb-level`;
        const said = (/** @type {string} */ batch) =>
          evaluate(`document.querySelector('${level(batch)}')?.textContent.trim() ?? null`);
        // The steps come in parts: until the strong one is there, the band names the model of those it has.
        await until(`document.querySelector('${level('q1-b1')}')?.textContent.includes('${w.card}')`);
        assert.equal(await said('q1-b1'), `${w.card} · claude-opus-5-6`);
        assert.equal(await said('q2-b1'), `${w.second} · gemini-4-neon-medium`);
        assert.deepEqual(await evaluate(bars(level('q1-b1') + ' bx-level-bars')), [
          [3, 3, `${w.card} · claude-opus-5-6`],
        ]);
        // The whole line fits its band, the model's name with it, also at 390 px.
        for (const width of [390, 1440]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 1036,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await until(`!!document.querySelector('.bx-bb-level')`, 15000);
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('.bx-bb-level')].every((n) => n.scrollWidth <= n.clientWidth)`,
            ),
            true,
            `${width} px`,
          );
        }
        await stackAll(b);
        const cards = await evaluate(
          `[...document.querySelectorAll('[data-batch-id="q1-b1"] bx-step-card')].map((c) => c.querySelector('.bx-sc-row-state')?.textContent.trim() ?? '')`,
        );
        const strong = cards.filter((/** @type {string} */ c) => c.includes(w.card));
        assert.equal(strong.length, 1, JSON.stringify(cards));
        assert.deepEqual(await evaluate(bars('[data-batch-id="q1-b1"] bx-step-card bx-level-bars')), [
          [1, 3, w.title + w.small],
          [3, 3, w.title + w.strong],
        ]);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );

        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        const node = (/** @type {number} */ n) =>
          `document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T${String(n).padStart(2, '0')}"]')`;
        await until(`document.querySelectorAll('.wg-node-box bx-level-bars').length === 3`, 15000);
        /** @type {[number, number, string][]} */
        const three = [
          [1, 3, w.title + w.small],
          [3, 3, w.title + w.strong],
          [2, 3, w.title + w.middle],
        ];
        const sorted = (/** @type {unknown[][]} */ all) => [...all].sort((x, y) => Number(x[0]) - Number(y[0]));
        assert.deepEqual(sorted(await evaluate(bars('.wg-node-box bx-level-bars'))), sorted(three));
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
        assert.deepEqual(await evaluate(bars('[data-testid="wg-detail"] bx-level-bars')), [[2, 3, w.title + w.middle]]);
        // A step without a tier says nothing.
        await evaluate(`${node(6)}.click()`);
        await until(`document.querySelector('[data-testid="wg-detail"]')?.textContent.includes('F-001-T06')`, 5000);
        assert.equal(await evaluate(words), null);
        assert.deepEqual(await evaluate(axeRun('[data-testid="wg-detail"]')), { violations: [], undecided: [] });
        await evaluate(`document.querySelector('[data-testid="wg-view-tree"] button').click()`);
        // The tree starts folded: open its groups until the steps show.
        await until(
          `(() => { document.querySelector('.wg-tree-group[aria-expanded="false"]')?.click(); return document.querySelectorAll('.wg-tree-card bx-level-bars').length === 3; })()`,
          15000,
        );
        assert.deepEqual(sorted(await evaluate(bars('.wg-tree-card bx-level-bars'))), sorted(three));
        await evaluate(`document.querySelector('[data-testid="wg-layout-treemap"] button').click()`);
        // The treemap opens on its projects: the project, its area, its record, then the record's steps.
        for (const kind of ['project', 'area', 'record']) {
          const head = `document.querySelector('[data-testid="wg-head-${kind}"]')`;
          await until(`!!${head}`, 10000);
          await evaluate(`${head}.click()`);
        }
        await until(`document.querySelectorAll('bx-step-card bx-level-bars').length === 3`, 15000);
        assert.deepEqual(sorted(await evaluate(bars('bx-step-card bx-level-bars'))), sorted(three));
        assert.deepEqual(errors, []);
      });
    } finally {
      await fixture.close();
    }
  });
}
