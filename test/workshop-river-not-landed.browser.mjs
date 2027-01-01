// @ts-check
// F-191-T30 (picture the owner approved 2027-01-01): a pull request that did not land stays on its repository's lander
// card with who has it, also with no lander running, and its words open its step. English and Italian, axe, 1440 and
// 390 px. In Chrome (run `npm run build` first). RIVER_SHOTS=<folder> keeps the pictures. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const SHOTS = process.env.RIVER_SHOTS;
const CLOCK = pinClock();
const green = (/** @type {number} */ number) => ({
  repo: 'alpha',
  number,
  status: 'green',
  checks: { passed: 4, total: 4 },
  failed: [],
  mergedAt: null,
  train: null,
});
const WORDS = {
  en: {
    count: '3 need work',
    rows: ['not landed · keeper on it', 'not landed · author on it', 'not landed · your turn'],
  },
  it: {
    count: '3 da sistemare',
    rows: ['non entrata · al custode', 'non entrata · all’autore', 'non entrata · tocca a te'],
  },
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(`a PR that did not land stays on the card and opens its step (${language})`, { timeout: 120000 }, async () => {
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      landingRead: async () => ({
        state: 'ready',
        trains: [],
        landers: [],
        prs: [41, 42, 43].map(green),
        notLanded: [
          { repo: 'alpha', pr: 41, who: 'keeper' },
          { repo: 'alpha', pr: 42, who: 'author' },
          { repo: 'alpha', pr: 43, who: 'owner' },
        ],
      }),
      setup: (store) => store.queues().progress(1, 'alpha:F-001-T01', { state: 'done', pr: 41 }),
    });
    const board = `document.querySelector('[data-testid="rv-board"]')`;
    const list = `[...${board}.querySelectorAll('[data-row="landers"] .bx-lb-row .bx-lb-why')]`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        // The board is drawn again after a resize: its place and size are the same in ten frames on end.
        const settled = () =>
          until(
            `new Promise((done) => { const at = () => JSON.stringify(${board}.getBoundingClientRect()); const first = at(); let n = 0; const frame = () => (at() !== first ? done(false) : ++n === 10 ? done(true) : requestAnimationFrame(frame)); requestAnimationFrame(frame); })`,
            5000,
          );
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: width < 600 ? 844 : 1000,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          if (width === 1440) {
            await fixture.open(b);
            await evaluate(AXE_SOURCE);
          }
          await until(`${board}?.querySelectorAll('[data-row="landers"]').length === 1`, 15000);
          if (width === 1440) await stackAll({ evaluate, until });
          await until(`${list}.length === 3 && (${board}.dataset.phone === '') === ${width < 600}`, 5000);
          await settled();
          const said = await evaluate(
            `({ count: ${board}.querySelector('[data-row="landers"] .bx-lb-meta').textContent.trim(), rows: ${list}.map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()), cut: ${list}.some((e) => e.scrollWidth > e.clientWidth) })`,
          );
          assert.deepEqual(said, { ...WORDS[language], cut: false }, `${width} px`);
          if (SHOTS)
            writeFileSync(
              join(SHOTS, `not-landed-${language}-${width}.png`),
              Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
            );
          else
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe at ${width}`,
            );
        }
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await until(`${list}[0]?.matches('button') && ${board}.dataset.phone !== ''`, 5000);
        await settled();
        await evaluate(`${list}[0].click()`);
        await until(`document.querySelector('[data-panel="step"]')?.textContent.includes('F-001-T01')`, 5000);
      });
    } finally {
      fixture.close();
    }
  });
