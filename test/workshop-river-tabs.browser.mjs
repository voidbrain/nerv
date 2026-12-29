// @ts-check
// B-381 (owner, 2026-12-14: "river page is missing the buttons panels so i cannot navigate pages"): while the River
// shows, the Workshop's view tabs (Steps, Your turn, Order, Summary) stay in the panel head with Steps selected, the
// view picker stays above the river with River pressed, and the app's page links stay in view; picking another view
// from either works. The River's own toolbar row stays in the head. At 1440 and at 390 px; Italian and English; axe
// clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = { en: { steps: 'Steps' }, it: { steps: 'Passi' } };

const shown = (/** @type {string} */ sel) =>
  `(() => { const e = document.querySelector('${sel}'); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; })()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  for (const [width, height, mobile] of /** @type {const} */ ([
    [1440, 1000, false],
    [390, 844, true],
  ])) {
    test(
      `the River keeps the view tabs and the view picker (${language}, ${width} px)`,
      { timeout: 180000 },
      async () => {
        const w = WORDS[language];
        const fixture = await riverMock({ language, clock: CLOCK });
        try {
          await browser(async (b) => {
            const { page, evaluate, until, errors } = b;
            await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
            await fixture.open(b);
            const tablist = '.view-tabs-wrap [role="tablist"]';
            await until(shown(tablist), 10000);
            assert.equal(
              await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').getAttribute('aria-selected')`),
              'true',
              'Steps is the selected tab',
            );
            assert.equal(
              await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').textContent.trim()`),
              w.steps,
            );
            assert.ok(await evaluate(shown('[data-testid="wg-view-river"] button')), 'the view picker shows');
            assert.equal(
              await evaluate(
                `document.querySelector('[data-testid="wg-view-river"] button').getAttribute('aria-pressed')`,
              ),
              'true',
              'River is pressed',
            );
            assert.ok(await evaluate(shown('[data-testid="rv-tools"]')), 'the River toolbar shows');
            assert.ok(await evaluate(shown('nerv-page-header nav a')), 'the page links show');
            assert.equal(await evaluate(`!!document.querySelector('[data-testid="rv-back"]')`), false, 'no crumb');
            assert.equal(
              await evaluate(`document.documentElement.scrollWidth <= ${width + 1}`),
              true,
              'no horizontal scroll',
            );
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('.nerv-panel [bx-card-meta]')),
              { violations: [], undecided: [] },
              'axe head',
            );
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-bar"]')),
              { violations: [], undecided: [] },
              'axe bar',
            );

            // The view picker leads to another view, and back to the River.
            await evaluate(`document.querySelector('[data-testid="wg-view-tree"] button').click()`);
            await until(
              `!!document.querySelector('[data-testid="wg-tree"]') && !document.querySelector('[data-testid="wg-river"]')`,
              10000,
            );
            await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
            await until(`!!document.querySelector('[data-testid="wg-river"] bx-river')`, 10000);
            // The view tabs lead to another tab.
            await until(shown('[data-testid="li-tab-summary"]'), 10000);
            await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
            await until(
              `document.querySelector('[data-testid="li-tab-summary"]').getAttribute('aria-selected') === 'true' && !!document.querySelector('nerv-summary-panel') && !document.querySelector('[data-testid="wg-river"]')`,
              10000,
            );
            assert.deepEqual(errors, [], 'no page errors');
          });
        } finally {
          fixture.close();
        }
      },
    );
  }
}
