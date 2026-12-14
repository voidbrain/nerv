// @ts-check
// F-181-T39: each River queue head has its ⋯ (the approved mock, docs/design/river-v2/mock2-1440.png), a 🧱 Bricks
// bx-menu at the button: a queue running now offers Stack or Unstack (what the head's Stack does) and Ask Misato (what
// the Run block's link does); a queue set for later offers Remove, which takes its run out of the saved runs, so its
// dashed head and its Run block row go. On the mock suite's live-shaped fixture (test/fixtures/river-mock.mjs).
// Italian and English; axe clean with the menu open. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    more: 'Actions for Queue A',
    running: ['Unstack', 'Ask Misato'],
    folded: ['Stack', 'Ask Misato'],
    later: ['Remove'],
    laterRow: /^Start 1 agent at /,
  },
  it: {
    more: 'Azioni per Coda A',
    running: ['Non impilare', 'Chiedi a Misato'],
    folded: ['Impila', 'Chiedi a Misato'],
    later: ['Rimuovi'],
    laterRow: /^Avvia 1 agente alle /,
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's queue heads open their ⋯ menu (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const items = `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].map((i) => i.textContent.trim())`;
    const more = (/** @type {number} */ i) => `${river}.querySelectorAll('.bx-rv-head .bx-rv-more')[${i}]`;
    const choose = (/** @type {string} */ word) =>
      `[...document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]')].find((i) => i.textContent.trim() === ${JSON.stringify(word)}).click()`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        // Queue A, Queue B and the later Queue C: each head has its ⋯, named for its queue.
        assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-more').length`), 3);
        assert.equal(
          await evaluate(`${more(0)}.getAttribute('aria-label').replace(/\\u00a0/g, ' ')`),
          w.more,
        );

        // A queue running now, stacked as cards: Unstack folds it to its ticks, as the head's Stack does.
        await evaluate(`${more(0)}.click()`);
        await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
        assert.deepEqual(await evaluate(items), w.running);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
        await evaluate(choose(w.running[0]));
        await until(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li').length === 10`, 5000);
        assert.equal(
          await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack')[0].getAttribute('aria-pressed')`),
          'false',
        );
        // Folded, the same menu offers Stack again.
        await evaluate(`${more(0)}.click()`);
        await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
        assert.deepEqual(await evaluate(items), w.folded);
        // Ask Misato opens the Workshop's chat, as the Run block's link does.
        await evaluate(choose(w.folded[1]));
        await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-panel')`, 5000);
        await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

        // The queue set for later: Remove takes its run out; its dashed head and its Run block row go.
        assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head[data-later]').length`), 1);
        await evaluate(`${more(2)}.click()`);
        await until(`document.querySelectorAll('[data-testid="rv-queue-menu"] [role="menuitem"]').length > 0`, 5000);
        assert.deepEqual(await evaluate(items), w.later);
        await evaluate(choose(w.later[0]));
        await until(`${river}.querySelectorAll('.bx-rv-head[data-later]').length === 0`, 5000);
        const rows = await evaluate(
          `[...document.querySelectorAll('[data-testid="rv-run-row"] summary')].map((s) => s.textContent.trim())`,
        );
        assert.ok(!rows.some((/** @type {string} */ r) => w.laterRow.test(r)), JSON.stringify(rows));
      });
    } finally {
      fixture.close();
    }
  });
}
