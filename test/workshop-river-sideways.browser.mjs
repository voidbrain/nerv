// @ts-check
// F-238-T15: with six or eight queues, or the plan widened (since F-261-T01 by its dock's handle), the River scrolls sideways. The head of the steps in no
// batch, with its Group by and its Flow or List switch, stays in the width in view from one end to the other, and the
// side where more lies shows it (🧱 Bricks:F-033-T69). In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;
const LOOK = `(() => {
  const area = ${RIVER}.querySelector('.bx-rv-scroll');
  const view = area.getBoundingClientRect();
  const end = view.left + area.clientWidth;
  const parts = [...area.querySelectorAll('.bx-rv-pool-head > *, .bx-rv-views button')].map((e) => e.getBoundingClientRect());
  return {
    whole: parts.length > 3 && parts.every((r) => r.left >= view.left - 1 && r.right <= end + 1),
    left: area.hasAttribute('data-more-left'),
    right: area.hasAttribute('data-more-right'),
  };
})()`;

for (const [language, queues] of /** @type {const} */ ([
  ['en', 6],
  ['it', 8],
]))
  test(
    `with ${queues} queues the pool's head stays in view while the River scrolls sideways (${language})`,
    { timeout: 180000 },
    async () => {
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        later: false,
        night: false,
        // The queues plan every free step: those that wait on another project's stay in the pool.
        dependsOn: Object.fromEntries([91, 92, 93].map((n) => [`alpha:F-001-T${n}`, ['gamma:F-009-T01']])),
        batches: [21, 31, 41, 51, 61, 71]
          .slice(0, queues - 2)
          .map((from) => Array.from({ length: 9 }, (_, i) => `alpha:F-001-T${from + i}`)),
      });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          const key = (/** @type {string} */ k) =>
            `document.querySelector('bx-dock .bx-dock-width').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`;
          for (const width of [1440, 1920]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 1000,
              deviceScaleFactor: 1,
              mobile: false,
            });
            for (const plan of ['open', 'widened']) {
              const when = `${queues} queues at ${width} px, the plan ${plan}`;
              const isWide = `document.querySelector('[data-testid="rv-plan"]').getBoundingClientRect().width > 400`;
              if ((await evaluate(isWide)) !== (plan === 'widened')) {
                await evaluate(key(plan === 'widened' ? 'End' : 'Home'));
                await until(`${isWide} === ${plan === 'widened'}`, 5000);
              }
              await until(`${RIVER}.querySelectorAll('.bx-rv-head').length === ${queues}`, 15000);
              await until(`!!${RIVER}.querySelector('.bx-rv-views button')`, 15000);
              await new Promise((done) => setTimeout(done, 700));
              const over = await evaluate(
                `(() => { const a = ${RIVER}.querySelector('.bx-rv-scroll'); a.scrollTo({ left: 0 }); return a.scrollWidth - a.clientWidth; })()`,
              );
              // Six queues fit a wide window with the plan as it opens: then nothing is shown at the sides.
              const more = over > 1;
              if (width === 1440 || queues === 8) assert.ok(more, `${when}: it scrolls sideways (${over})`);
              const seen = async (/** @type {number} */ left, /** @type {object} */ want) => {
                await evaluate(`${RIVER}.querySelector('.bx-rv-scroll').scrollTo({ left: ${left} })`);
                await new Promise((done) => setTimeout(done, 300));
                assert.deepEqual(await evaluate(LOOK), want, `${when}, scrolled ${left} of ${over}`);
              };
              await seen(0, { whole: true, left: false, right: more });
              if (more) {
                if (over > 4) await seen(Math.round(over / 2), { whole: true, left: true, right: true });
                await seen(over, { whole: true, left: true, right: false });
              }
              assert.deepEqual(
                await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
                { violations: [], undecided: [] },
                `axe, ${when}`,
              );
            }
          }
        });
      } finally {
        fixture.close();
      }
    },
  );
