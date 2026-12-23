// @ts-check
// B-435-T03: the River's "Not in a batch yet" list (seen 2026-12-16 on NERV-01: "why minimized days still show tasks?",
// "word cut out"): a collapsed group (▸) shows no milestone rows under it until it opens, and the time column shows its
// whole label ("tomorrow ~23:00", never "morrow ~23:00"), at 1440 and 390 px. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs: next week's group is collapsed and holds the milestones). Italian and English; axe
// clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const TOMORROW = { en: /^tomorrow ~\d\d:\d\d/, it: /^domani ~\d\d:\d\d/ };

/** Each row of the list: its group (null for a milestone row), its label, whether it is open, whether it is cut. */
const ROWS = `[...document.querySelectorAll('bx-river-pool .bx-rv-flow-row')].map((row) => {
  const label = row.querySelector('.bx-rv-flow-label');
  const cut = label ? label.getBoundingClientRect().left < row.getBoundingClientRect().left - 0.5 : false;
  return {
    group: row.getAttribute('data-pool-group'),
    label: label?.textContent.replace(/\\s+/g, ' ').trim() ?? null,
    open: label?.getAttribute('aria-expanded') ?? null,
    milestone: !!row.querySelector('.bx-rv-mschip'),
    cut,
  };
})`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River's unbatched list hides a collapsed group's rows and shows whole labels (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const fixture = await riverMock({ language, clock: CLOCK });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await fixture.open(b);
          await until(`!!document.querySelector('bx-river-pool .bx-rv-flow-row[data-pool-group="next-week"]')`, 10000);
          /** @type {{ group: string | null, label: string | null, open: string | null, milestone: boolean, cut: boolean }[]} */
          let rows = await evaluate(ROWS);
          // The time column: tomorrow's label whole, and no label cut at its start.
          assert.match(rows.find((r) => r.group === 'tomorrow')?.label ?? '', TOMORROW[language]);
          assert.deepEqual(
            rows.filter((r) => r.cut).map((r) => r.label),
            [],
          );
          // A collapsed group shows no milestone rows under it.
          const after = (/** @type {typeof rows} */ list, /** @type {string} */ group) => {
            const at = list.findIndex((r) => r.group === group);
            const end = list.findIndex((r, i) => i > at && r.group !== null);
            return list.slice(at + 1, end === -1 ? undefined : end);
          };
          assert.equal(rows.find((r) => r.group === 'next-week')?.open, 'false');
          assert.deepEqual(after(rows, 'next-week'), []);
          // Opened, it shows its milestones.
          await evaluate(`document.querySelector('[data-pool-group="next-week"] .bx-rv-flow-label').click()`);
          await until(`${ROWS}.some((r) => r.milestone)`, 5000);
          rows = await evaluate(ROWS);
          assert.ok(after(rows, 'next-week').every((r) => r.milestone));
          assert.ok(after(rows, 'next-week').length > 0);

          // B-459: the opened group reroutes bx-river's lines; axe runs once they hold still.
          await svgStill(evaluate, '[data-testid="wg-river"]');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
          // On a phone the labels are whole too.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(`document.documentElement.clientWidth === 390`, 5000);
          await until(`!!document.querySelector('bx-river-pool .bx-rv-flow-row[data-pool-group="tomorrow"]')`, 10000);
          rows = await evaluate(ROWS);
          assert.deepEqual(
            rows.filter((r) => r.cut).map((r) => r.label),
            [],
          );
        });
      } finally {
        fixture.close();
      }
    },
  );
}

// B-459: bx-river's dependency lines (the .bx-rv-lines SVG over the whole River, pointer-events none) overlap every
// River text, so axe leaves them undecided; the test accepts bx-river (its texts are measured by textContrast). When
// the lines are rerouted while axe runs, axe cannot build a unique selector and names a text ":root > …"; resolved
// from the context ([data-testid="wg-river"], outside bx-river), it was reported (CI, #1951 and #2078). An undecided
// node is matched against the accepted scopes by the element axe measured, not by its selector.
test('an undecided node inside an accepted scope stays accepted when axe names it ":root > …"', async () => {
  await browser(async ({ evaluate }) => {
    await evaluate(`document.body.innerHTML = '<div id="wrap"><bx-river><span id="t">11:00</span></bx-river></div>';
      window.axe = { run: async (_scope, options) => ({ violations: [], incomplete: [{ id: 'color-contrast', nodes: [{
        target: [':root > span'], any: [{ message: 'overlapped' }],
        ...(options?.elementRef ? { element: document.getElementById('t') } : {}) }] }] }) }; true`);
    assert.deepEqual(await evaluate(axeRun('#wrap', { 'bx-river': 'textContrast(nerv-river)' })), {
      violations: [],
      undecided: [],
    });
  });
});
