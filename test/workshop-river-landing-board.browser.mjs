// @ts-check
// F-238-T04: the landing board (owner layout 2026-12-18): under the queues, a card per repository with a lander running
// (the PRs it waits on and why) and right below it its trains, or why there is none; an arrow from each queue to the
// landers its PRs went to. On the mock suite's fixture (test/fixtures/river-mock.mjs): one lander carries train #78 and
// waits on two PRs, fed by both queues; the River still fits its window. Italian and English, axe at 1440 and 390 px. In
// Chrome (run `npm run build` first). RIVER_SHOTS=<folder> keeps the pictures. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const landing = (/** @type {number} */ number, /** @type {string} */ status, over = {}) => ({
  repo: 'alpha',
  number,
  status,
  checks: { passed: 14, total: 14 },
  failed: [],
  mergedAt: null,
  train: null,
  ...over,
});
const PRS = [landing(9, 'draft'), landing(82, 'pending', { checks: { passed: 9, total: 14 } })];
const LANDERS = [{ repo: 'alpha', prs: [9, 82, 76, 77] }];
const WAITING = [
  {
    repo: 'alpha',
    number: null,
    members: [9, 82],
    checks: 'running',
    failed: [],
    landed: false,
    mergedAt: null,
    startedAt: null,
    prs: [
      { number: 9, title: 'Queue A batch 14', checks: 'passed', merged: false },
      { number: 82, title: 'Queue B batch 7', checks: 'running', merged: false },
    ],
  },
];
const WORDS = {
  en: {
    waits: ['#9 Queue A batch 14 · sent back', '#82 Queue B batch 7 · checks 9/14'],
    train: 'Train #78 · checks running',
    fed: /^fed by Q-01, Q-02$/,
  },
  it: {
    waits: ['#9 Queue A batch 14 · da rifare', '#82 Queue B batch 7 · controlli 9/14'],
    train: 'Treno #78 · controlli in corso',
    fed: /^dalle code Q-01, Q-02$/,
  },
};
const SHOTS = process.env.RIVER_SHOTS;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the landing board draws each lander over its trains (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      prs: PRS,
      landers: LANDERS,
      waiting: WAITING,
      setup: (store) => store.queues().progress(2, 'alpha:F-001-T11', { state: 'done', pr: 82 }),
    });
    const board = `document.querySelector('[data-testid="rv-board"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await fixture.open(b);
        await evaluate(AXE_SOURCE);
        const texts = (/** @type {string} */ sel) =>
          evaluate(
            `[...${board}.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent.replace(/\\s*·\\s*/g, ' · ').replace(/\\s+/g, ' ').trim())`,
          );
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await until(`!!${board}`, 15000);
          await until(`${board}.querySelectorAll('[data-row="landers"] li').length === 2`, 15000);
          assert.deepEqual(await texts('[data-row="landers"] li'), w.waits);
          assert.deepEqual(await texts('.bx-lb-train-head'), [w.train]);
          assert.match((await texts('.bx-lb-from'))[0].replace(/\u00a0/g, ' '), w.fed);
          // The train card sits right under its lander, in the same column.
          const [lander, train] = await evaluate(
            `['landers', 'trains'].map((r) => { const b = ${board}.querySelector('[data-row="' + r + '"]').getBoundingClientRect(); return { left: b.left, top: b.top, bottom: b.bottom }; })`,
          );
          assert.equal(train.left, lander.left);
          assert.ok(train.top >= lander.bottom, 'the train is under its lander');
          // An arrow from each queue; on a phone they go and "fed by" says it.
          assert.equal(
            await evaluate(
              `[...${board}.querySelectorAll('.bx-lb-arrows line')].filter((l) => l.getBoundingClientRect().height > 0).length`,
            ),
            width < 600 ? 0 : 2,
          );
          assert.equal(
            await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),
            true,
            'no sideways scroll',
          );
          if (SHOTS) {
            await new Promise((done) => setTimeout(done, 500));
            const save = async (/** @type {string} */ name) =>
              writeFileSync(
                join(SHOTS, `board-${language}-${width}${name}.png`),
                Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
              );
            await save('');
            await evaluate(`${board}.scrollIntoView({ block: 'end' })`);
            await save('-board');
          }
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
  });
}
