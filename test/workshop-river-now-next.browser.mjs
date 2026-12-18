// @ts-check
// B-451: the now line holds what is on the table now (owner 2026-12-18: "now should be now, what we have now on the
// table, working or stuck. the following are just not now. i would change nothin other than separate real now from
// close future"): under it only each queue's current batch, running or waiting; every forecast batch sits below, under
// a Next heading, with the same cards, times and day lines (🧱 Bricks:F-033-T41's `next`). On the mock suite's
// live-shaped fixture (test/fixtures/river-mock.mjs). Italian and English, axe at 1440 and 390 px. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = { en: { next: 'Next', queue: 'Queue' }, it: { next: 'Prossimi', queue: 'Coda' } };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the now line holds only the current batches, the forecast under Next (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const fixture = await riverMock({ language, clock: CLOCK });
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      const ids = (/** @type {string} */ zone) =>
        `[...(${river}.querySelector('${zone}')?.querySelectorAll('bx-batch-band') ?? [])].map((b) => b.dataset.batchId)`;
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          for (const width of [1440, 390]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: width < 600,
            });
            // On the phone the River shows one queue at a time: Queue A's tab.
            const tab = `[...document.querySelectorAll('[role="tab"]')].find((t) => /^${w.queue}\\sA$/.test(t.textContent.trim()))`;
            if (width < 600) {
              await until(`!!${tab}`, 10000);
              await evaluate(`${tab}.click()`);
            }
            await until(`(${ids('[data-zone="running"]')}).length > 0`, 15000);
            const now = await evaluate(ids('[data-zone="running"]'));
            // Under the now line: each shown queue's current batch, its first, and nothing after it.
            const queues = width < 600 ? ['q1'] : ['q1', 'q2'];
            assert.deepEqual(
              now.map((/** @type {string} */ id) => id.split('-')[0]).sort(),
              queues,
              JSON.stringify(now),
            );
            assert.ok(
              now.every((/** @type {string} */ id) => id.endsWith('-b1')),
              `only the current batches under now: ${JSON.stringify(now)}`,
            );
            // Below it, the Next band: its heading in words, then the forecast batches.
            const next = `${river}.querySelector('[data-zone="queued"]')`;
            assert.equal(await evaluate(`${next}?.getAttribute('aria-label')`), w.next, `the Next band at ${width}`);
            assert.equal(await evaluate(`${next}.querySelector('.bx-rv-next').textContent.trim()`), w.next);
            const later = await evaluate(ids('[data-zone="queued"]'));
            assert.ok(later.length > 0, 'forecast batches under Next');
            assert.ok(later.every((/** @type {string} */ id) => !now.includes(id)));
            // The forecast keeps its times on the rail.
            assert.ok(
              (await evaluate(`[...${next}.querySelectorAll('.bx-rv-rail')].map((r) => r.textContent.trim())`)).every(
                (/** @type {string} */ t) => /^\d\d:\d\d$/.test(t),
              ),
            );
            assert.ok(
              await evaluate(
                `${next}.getBoundingClientRect().top >= ${river}.querySelector('[data-zone="running"]').getBoundingClientRect().bottom - 1`,
              ),
              'the Next band under the current batches',
            );
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe at ${width}`,
            );
          }
        });
      } finally {
        fixture.close();
      }
    },
  );
}
