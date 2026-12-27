// @ts-check
// B-361: on a phone (390 px wide) the River fills the room below its toolbar to the bottom of the window, as
// mock2-390.png draws it, and its running batch shows; it was a strip a few lines high under the Past heading.
// F-181-T35: its toolbar is the mock's one row (Find, Now, Plan, ⋯), ⋯ holding Stack all and + Queue.
// At 390x844 and 390x1600, English. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

test(
  'on a phone the River fills the window below its toolbar and shows the running batch',
  { timeout: 120000 },
  async () => {
    const river = await riverMock({ language: 'en', clock: CLOCK });
    try {
      await browser(async (b) => {
        // F-181-T56: on a small phone (390x667) the River starts, down to its now line, in the first screen.
        await b.page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 667,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await river.open(b);
        await b.until(`!!document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"]')`, 10000);
        await b.until(
          `document.querySelector('[data-testid="wg-river"] .bx-rv-now').getBoundingClientRect().bottom <= innerHeight`,
          5000,
        );
        for (const height of [844, 1600]) {
          await b.page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await river.open(b);
          await b.until(`!!document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"]')`, 10000);
          // Let the River measure its room after the queue tabs and the Landing zone are drawn.
          await new Promise((done) => setTimeout(done, 500));
          const m = await b.evaluate(`(() => {
          const area = document.querySelector('[data-testid="wg-river"] bx-river .bx-rv-scroll');
          const band = document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"]');
          // As it opens, the past is above the area's top (B-535): what is left to show starts there.
          const left = area.scrollHeight - area.scrollTop;
          area.scrollTop = 0;
          band.scrollIntoView({ block: 'start' });
          const a = area.getBoundingClientRect();
          const r = band.getBoundingClientRect();
          return { top: a.top + scrollY, bottom: a.bottom, height: a.height, all: left <= area.clientHeight + 1,
            // its head (label, status, counts) shows in the area and the window
            band: r.height > 0 && r.top >= a.top - 1 && r.top + 40 <= a.bottom && r.top + 40 <= innerHeight };
        })()`);
          // The River's scroll area reaches the window's bottom (or shows all there is from where it opens), never a strip.
          assert.ok(m.all || m.height >= height - m.top - 48, `${height}: area ${JSON.stringify(m)}`);
          assert.ok(m.height >= 240, `${height}: area ${m.height} px tall`);
          assert.ok(m.band, `${height}: the running batch shows (${JSON.stringify(m)})`);
          const row = await b.evaluate(`(() => {
          const tools = document.querySelector('.rv-tools');
          const box = tools.getBoundingClientRect();
          const parts = ['.rv-find', '[data-testid="rv-now"]', '[data-testid="rv-plan-open"]', '[data-testid="rv-more"]']
            .map((s) => tools.querySelector(s)?.getBoundingClientRect());
          return { found: parts.every(Boolean), middles: parts.filter(Boolean).map((r) => Math.round(r.top + r.height / 2)),
            inside: parts.filter(Boolean).every((r) => r.right <= box.right + 1) };
        })()`);
          assert.ok(row.found && row.inside, `${height}: the toolbar's parts ${JSON.stringify(row)}`);
          assert.ok(
            Math.max(...row.middles) - Math.min(...row.middles) <= 8,
            `${height}: one row ${JSON.stringify(row)}`,
          );
          await b.evaluate(`document.querySelector('[data-testid="rv-more"] button').click()`);
          await b.until(`!document.querySelector('[data-testid="rv-more"] [role="group"]').hidden`, 5000);
          assert.ok(
            await b.evaluate(`!!document.querySelector('[data-testid="rv-more"] [role="group"] nerv-queue-form')`),
            `${height}: ⋯ holds + Queue`,
          );
          await b.evaluate(`document.querySelector('[data-testid="rv-more"] button').click()`);
        }
      });
    } finally {
      river.close();
    }
  },
);
