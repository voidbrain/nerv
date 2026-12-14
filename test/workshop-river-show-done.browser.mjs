// @ts-check
// F-166-T37 (owner answer 2026-12-13): the River's Show done switch reads and writes the Workshop's one saved Show done;
// off, a running batch's done steps leave its band (its cards when stacked, its ticks when folded), on they come back
// in their order, a done card saying so; the band's count still counts them. Italian and English, axe clean. In Chrome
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

          // Off: the stacked batch lists its 7 open steps; its count still says 3 of 10 done.
          await until(`${cards}.length === 7`, 10000);
          assert.match(
            await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-head').textContent`),
            /3\/10/,
          );
          // Folded, it draws a tick per open step, none done.
          await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack')[0].click()`);
          await until(`${ticks}.length === 7`, 5000);
          assert.equal(await evaluate(`${ticks}.filter((l) => l.dataset.state === 'done').length`), 0);

          // On: the done ticks come back first, in the batch's order.
          await evaluate(`${sw}.click()`);
          await until(`${sw}.getAttribute('aria-checked') === 'true' && ${ticks}.length === 10`, 5000);
          assert.deepEqual((await evaluate(`${ticks}.map((l) => l.dataset.state)`)).slice(0, 4), [
            'done',
            'done',
            'done',
            'running',
          ]);
          // Stacked again, the done steps are cards that say they are done.
          await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack')[0].click()`);
          await until(`${cards}.length === 10`, 5000);
          const metas = await evaluate(
            `${cards}.map((c) => c.querySelector('.bx-sc-meta-text')?.textContent.trim() ?? '')`,
          );
          assert.equal(metas.filter((m) => m.split(' · ').includes(w.done)).length, 3, JSON.stringify(metas));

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
