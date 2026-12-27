// @ts-check
// F-238-T11: beside its side column at 1440 px the River shows four queues whole, as drawn (docs/design/river-v2/
// compact-1440.png), with every dependency's line on as well: nothing scrolls sideways and the list's Flow or List
// switch is in view, with the plan column and with a batch's panel. In Chrome (run `npm run build` first). Neutral
// invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;

for (const [language, needs] of /** @type {const} */ ([
  ['en', true],
  ['it', true],
  ['en', false],
]))
  test(
    `four queues fit beside the side column at 1440 px (${language}, ${needs ? 'with' : 'no'} dependencies)`,
    { timeout: 180000 },
    async () => {
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        later: false,
        batches: [21, 31].map((from) => Array.from({ length: 9 }, (_, i) => `alpha:F-001-T${from + i}`)),
        // Each queue's next steps wait for another queue's: a line through every gap.
        dependsOn: needs
          ? {
              'alpha:F-001-T41': ['alpha:F-001-T31'],
              'alpha:F-001-T45': ['alpha:F-001-T11'],
              'alpha:F-001-T55': ['alpha:F-001-T21'],
            }
          : {},
      });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await fixture.open(b);
          await until(`${RIVER}.querySelectorAll('[data-batch-id]').length > 4`, 15000);
          const fits = async (/** @type {string} */ when) => {
            await new Promise((done) => setTimeout(done, 700));
            assert.deepEqual(
              await evaluate(`(() => {
              const area = ${RIVER}.querySelector('.bx-rv-scroll');
              const edge = area.getBoundingClientRect().right;
              const view = area.querySelector('.bx-rv-views').getBoundingClientRect();
              return { queues: area.querySelectorAll('.bx-rv-head').length, over: area.scrollWidth - area.clientWidth, switchInView: view.right <= edge };
            })()`),
              { queues: 4, over: 0, switchInView: true },
              when,
            );
          };
          await fits('the plan column');
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          if (needs) await until(`${RIVER}.querySelectorAll('.bx-rv-need').length > 0`, 5000);
          await fits('the plan column, every line on');
          await evaluate(`${RIVER}.querySelector('[data-batch-id="q1-b1"] button.bx-bb').click()`);
          await until(`!!${RIVER}.querySelector('.rv-panel')`, 5000);
          await fits("a batch's panel, every line on");
        });
      } finally {
        fixture.close();
      }
    },
  );
