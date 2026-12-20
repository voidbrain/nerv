// @ts-check
// F-185-T18 (owner 2026-12-09, "can pause/stop/remove from a queue?"): each open step of the River's batch panel has a
// ⋯ menu with Move to queue N and Park, the card menu's choices; a finished step has none. Italian and English; axe
// clean. In Chrome (run `npm run build` first). Neutral invented data. The "waits on X, parked" words are unit-tested
// (test/queues.test.ts, parkedPrerequisite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: { park: 'Park', fresh: 'Add to new queue' },
  it: { park: 'Parcheggia', fresh: 'Aggiungi a una nuova coda' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a batch panel step has Move to queue and Park (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK });
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        await evaluate(`document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"] button').click()`);
        await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
        const panel = `document.querySelector('[data-testid="rv-panel"]')`;
        await until(`${panel}.querySelectorAll('.bx-gp-item-menu').length === 7`, 5000);
        // Steps 1–3 are done in the fixture: seven open steps have a menu, the three done ones none.
        assert.equal(await evaluate(`${panel}.querySelectorAll('.bx-gp-item-menu').length`), 7);
        await evaluate(`${panel}.querySelector('.bx-gp-item-menu button, button.bx-gp-item-menu').click()`);
        await until(`!!document.querySelector('[role="menu"] [role="menuitem"]')`, 5000);
        const items = await evaluate(
          `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((m) => m.textContent.trim())`,
        );
        assert.ok(items.includes(w.park), JSON.stringify(items));
        assert.ok(items.includes(w.fresh), JSON.stringify(items));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-panel"]')), { violations: [], undecided: [] });
      });
    } finally {
      fixture.close();
    }
  });
}
