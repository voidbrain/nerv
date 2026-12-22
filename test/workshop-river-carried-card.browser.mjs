// @ts-check
// B-458-T01: a carried card (a step skipped in an earlier batch and taken again) keeps its expected finish visible
// at the end of its second line, whatever the skip reason's length (B-435-T02), which the line cuts first and the hover
// says whole. F-238-T04 (docs/design/river-v2/matrix-1440.png, owner 2026-12-22): the second line is one line, the
// finish at its right end; the hours are in the hover. At 1440 px and 390 px, English and Italian.
// In Chrome (run `npm run build` first). Neutral invented data; the fixture is the carried test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

/** Q-01's batch before its store batch: F-001-T05 skipped there, then taken by batch 1. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  return [
    {
      queue: 1,
      batch: 0,
      frozen: at(400),
      ended: at(230),
      steps: [{ step: 'alpha:F-001-T05', state: 'skipped', pr: null, note: 'waits on a design', updated: at(235) }],
    },
  ];
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  for (const width of [1440, 390]) {
    test(
      `a carried card ends its second line with its finish (${language}, ${width} px)`,
      { timeout: 180000 },
      async () => {
        const fixture = await riverMock({ language, clock: CLOCK, past });
        const river = `document.querySelector('[data-testid="wg-river"]')`;
        try {
          await browser(async (b) => {
            const { evaluate, until, page } = b;
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 1000,
              deviceScaleFactor: 1,
              mobile: width < 600,
            });
            await fixture.open(b);
            const card = `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] bx-step-card')].find((c) => /F-001-T05/.test(c.querySelector('.bx-sc-id').textContent))`;
            // The store's batches arrive after the first draw, and with them the carry: wait for queue A's kept batch.
            await until(`/3\\/10/.test(${river}.querySelector('[data-batch-id="q1-b1"]').textContent)`, 10000);
            await stackAll({ evaluate, until });
            await until(`!!${card}?.querySelector('.bx-sc-meta-text')`, 10000);
            await until(`/Q-01·0/.test(${card}.textContent)`, 10000);
            const meta = `${card}.querySelector('.bx-sc-meta-text')`;
            const text = await evaluate(`${meta}.textContent.replace(/\\s+/g, ' ').trim()`);
            assert.match(text, /^~\d\d:\d\d$/, text);
            // Not cut, and on the same line as the words before it.
            const clipped = await evaluate(
              `(() => { const m = ${meta}; return m.scrollWidth > m.clientWidth + 1; })()`,
            );
            assert.equal(clipped, false, `second line clipped at ${width} px: ${text}`);
            assert.equal(
              await evaluate(
                `(() => { const mid = (e) => { const r = e.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); }; return Math.abs(mid(${meta}) - mid(${card}.querySelector('.bx-sc-row-state'))) <= 1 && ${card}.querySelector('.bx-sc-row-state').offsetHeight < 24; })()`,
              ),
              true,
              'one line',
            );
            // The reason, the project's name and the hours stay readable in the card's hover title.
            const title = await evaluate(`${card}.querySelector('button').getAttribute('title') ?? ''`);
            assert.match(title, /^Alpha:F-001-T05 .*waits on a design.* 1 h · ~\d\d:\d\d$/);
          });
        } finally {
          fixture.close();
        }
      },
    );
  }
}
