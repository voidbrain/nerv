// @ts-check
// F-238-T16 (owner 2026-12-31, "stack all should open later batches too"): while Stack all is pressed a batch planned
// later opens too; a card folded by hand ends it. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
const run = /** @type {const} */ ({ runner: 'claude', model: 'default', start: 'now' });

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`Stack all also opens the batches planned later (${language})`, { timeout: 120000 }, async () => {
    /** @type {import('../src/store.ts').Store | undefined} */
    let kept;
    // One job for queue 3: its first batch alone, until it gets more.
    const jobs = (/** @type {boolean} */ more) =>
      kept?.forecastSettings().save({
        queues: 3,
        hoursPerDay: 4,
        runs: [run, run, more ? run : { ...run, until: { steps: 1 } }],
      });
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      batches: [[21, 22, 23, 24, 25].map(id)],
      setup: (store) => {
        kept = store;
        jobs(false);
        Object.assign(store, { queueHealth: () => [] });
      },
    });
    const batches = `document.querySelectorAll('[data-testid="wg-river"] [data-batch-id]:not([data-zone="past"] *)')`;
    const all = `document.querySelector('[data-testid="rv-stack-all"]')`;
    const toggles = `[...${batches}].map((x) => x.querySelector('.bx-bb-stack-toggle')).filter(Boolean)`;
    const later = `document.querySelector('[data-testid="wg-river"] [data-batch-id="q3-b2"] .bx-bb-stack-toggle')`;
    const pressed = (/** @type {string} */ el) => `${el}?.getAttribute('aria-pressed')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        await until(`${toggles}.length > 0`, 15000);
        assert.equal(await evaluate(`!!${later}`), false, 'the later batch is not planned yet');
        if ((await evaluate(pressed(all))) !== 'true') await evaluate(`${all}.click()`);
        await until(`${pressed(all)} === 'true' && ${toggles}.every((x) => ${pressed('x')} === 'true')`, 5000);

        jobs(true);
        await fixture.open(b);
        await until(`!!${later}`, 15000);
        const closed = `[...${batches}].filter((x) => ${pressed("x.querySelector('.bx-bb-stack-toggle')")} === 'false').map((x) => x.dataset.batchId)`;
        assert.deepEqual(await evaluate(closed), [], 'every batch planned later is open');
        assert.equal(await evaluate(pressed(all)), 'true', 'and Stack all stays pressed');

        // One card folded by hand: the others stay open, and Stack all is off.
        await evaluate(`${later}.click()`);
        await until(`${pressed(later)} === 'false' && ${pressed(all)} === 'false'`, 5000);
        assert.equal(await evaluate(`${toggles}.filter((x) => ${pressed('x')} === 'false').length`), 1);
        await fixture.open(b);
        await until(`!!${later}`, 15000);
        assert.equal(await evaluate(pressed(later)), 'false', 'kept on this device');
        await evaluate(`${all}.click()`);
        await until(`${toggles}.every((x) => ${pressed('x')} === 'true')`, 5000);
        await evaluate(`${all}.click()`);
        await until(`${toggles}.every((x) => ${pressed('x')} === 'false') && ${pressed(all)} === 'false'`, 5000);
      });
    } finally {
      fixture.close();
    }
  });
}
