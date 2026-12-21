// @ts-check
// F-166-T37 (owner answers 2026-12-13 and 2026-12-14): the River's Show done switch reads and writes the Workshop's one
// saved Show done; off, a running batch's done step cards leave its stacked band, on they come back in their order, a
// done card saying so; the band's count still counts them, and a folded band's ticks always show its done steps. Italian and English, axe clean. In Chrome
// (run `npm run build` first) on the river mock's invented data and one fixed clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = { en: { showDone: 'Show done', done: 'done' }, it: { showDone: 'Mostra fatti', done: 'fatto' } };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River's Show done hides and shows a running batch's done steps (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const fixture = await riverMock({ language, clock: CLOCK });
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      const sw = `document.querySelector('[data-testid="rv-show-done"] button')`;
      const cards = `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] bx-step-card')]`;
      const ticks = `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li')]`;
      try {
        await browser(async (b) => {
          const { evaluate, until, errors } = b;
          await fixture.open(b);
          await until(`!!${sw}`, 10000);
          assert.equal(await evaluate(`${sw}.getAttribute('role')`), 'switch');
          assert.equal(await evaluate(`${sw}.getAttribute('aria-label')`), w.showDone);
          assert.equal(await evaluate(`${sw}.getAttribute('aria-checked')`), 'false', 'off by default');

          // F-181-T41 (owner 2026-12-19, "folded line"): off, the stacked batch still folds its 3 done steps first
          // ("✓ 3 done ▸", the approved mock), then shows at most four of its 7 open steps as cards; its count still
          // says 3 of 10 done. Every card stays in the band, folded or open.
          await until(`${cards}.length === 10`, 10000);
          assert.match(
            await evaluate(
              `${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack > bx-disclosure').textContent.replace(/\\s+/g, ' ').trim()`,
            ),
            new RegExp(`^✓ 3 ${w.done}\\b`),
          );
          assert.equal(
            await evaluate(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-stack > bx-step-card').length`),
            4,
            'four open cards, the rest folded',
          );
          assert.match(
            await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-head').textContent`),
            /3\/10/,
          );
          // Folded, it draws a tick per step, done ones included, whatever Show done says (owner 2026-12-14: "no, here
          // done ticks should be visible", the approved mock).
          await evaluate(`${river}.querySelector('[data-batch-id^="q1-"] .bx-bb-stack-toggle').click()`);
          await until(`${ticks}.length === 10`, 5000);
          assert.deepEqual((await evaluate(`${ticks}.map((l) => l.dataset.state)`)).slice(0, 4), [
            'done',
            'done',
            'done',
            'running',
          ]);

          // On: the ticks stay as they are.
          const saves = `performance.getEntriesByType('resource').filter((e) => e.name.endsWith('/api/live-index/views') && e.responseEnd > 0).length`;
          const before = await evaluate(saves);
          await evaluate(`${sw}.click()`);
          await until(`${sw}.getAttribute('aria-checked') === 'true' && ${ticks}.length === 10`, 5000);
          // The service has answered the save before the page goes.
          await until(`${saves} > ${before}`, 5000);
          assert.deepEqual((await evaluate(`${ticks}.map((l) => l.dataset.state)`)).slice(0, 4), [
            'done',
            'done',
            'done',
            'running',
          ]);
          // Stacked again (Stack all: a folded band has no toggle since 🧱 Bricks 0.37.0, F-181-T51), the done steps are
          // cards that say they are done.
          await evaluate(`document.querySelector('[data-testid="rv-stack-all"]').click()`);
          await until(`${cards}.length === 10`, 5000);
          const metas = await evaluate(
            `${cards}.map((c) => c.querySelector('.bx-sc-meta-text')?.textContent.trim() ?? '')`,
          );
          // A done card says its kind and done, no hours, waits or finish.
          assert.deepEqual(
            metas.slice(0, 3),
            [`code · ${w.done}`, `code · ${w.done}`, `code · ${w.done}`].map((m) =>
              language === 'it' ? m.replace('code', 'codice') : m,
            ),
            JSON.stringify(metas),
          );

          // Saved on the service: a reload keeps it on.
          await fixture.open(b);
          await until(`${sw}?.getAttribute('aria-checked') === 'true'`, 10000);
          await until(`${cards}.length === 10`, 10000);

          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        fixture.close();
      }
    },
  );
}
