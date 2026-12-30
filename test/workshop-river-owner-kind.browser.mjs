// @ts-check
// F-178-T12: on the River a folded queue's icon and a step of the pool draw 🧑‍🔧 for an owner step to do and 🤔 for one to
// decide, each with its words for screen readers; an owner step of another kind keeps its face. Italian and English;
// axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const WORDS = {
  en: { icon: ['yours to do', 'yours to decide'], pool: ['your step, to do', 'your step, to decide'], other: 'yours' },
  it: {
    icon: ['tuo da fare', 'tuo da decidere'],
    pool: ['passo tuo, da fare', 'passo tuo, da decidere'],
    other: 'tuo',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River draws what an owner step asks for (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({
      language,
      clock: pinClock(),
      owners: { 15: 'procedure', 16: 'decision', 95: 'procedure', 96: 'decision' },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1036,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await fixture.open(b);
        const icons = (/** @type {string} */ batch) =>
          evaluate(
            `[...${river}.querySelectorAll('[data-batch-id="${batch}"] .bx-bb-steps li[data-owner]')].map((l) => [l.querySelector('.bx-bb-glyph[aria-hidden="true"]')?.textContent.trim() ?? null, l.querySelector('button')?.getAttribute('aria-label')])`,
          );
        await until(`${river}.querySelectorAll('[data-batch-id="q2-b1"] .bx-bb-steps li').length === 10`, 10000);
        const kinds = await icons('q2-b1');
        assert.deepEqual(
          kinds.map((/** @type {string[]} */ [face]) => face),
          ['🧑‍🔧', '🤔'],
          JSON.stringify(kinds),
        );
        kinds.forEach((/** @type {string[]} */ [, words], /** @type {number} */ i) =>
          assert.ok(words.includes(w.icon[i]), `${words}: ${w.icon[i]}`),
        );
        // The kind the fixture always has, a check: as before.
        const [[face, words]] = await icons('q1-b1');
        assert.ok(face !== '🧑‍🔧' && face !== '🤔' && words.includes(w.other), JSON.stringify([face, words]));

        const chips = await evaluate(
          `['95', '96'].map((n) => ${river}.querySelector('[data-pool-step$="F-001-T' + n + '"]')).map((c) => c && [c.querySelector('.bx-rv-chip-owner[aria-hidden="true"]')?.textContent, c.querySelector('.bx-rv-chip-owner + .bx-sr-only')?.textContent, c.querySelector('.bx-rv-chip-meta')?.textContent])`,
        );
        assert.deepEqual(
          chips.map((/** @type {string[] | null} */ c) => c?.slice(0, 2)),
          [
            ['🧑‍🔧', w.pool[0]],
            ['🤔', w.pool[1]],
          ],
          JSON.stringify(chips),
        );
        // The face stands once on the chip.
        for (const [, , meta] of chips) assert.doesNotMatch(meta, /🧑|🤔/u);
        // The dock's panel scrolls (F-261-T01): the hint under its steps is read whole, not cut at the panel's edge.
        await evaluate(`document.querySelector('[data-panel="unplanned"] .bx-dock-body').scrollTop = 1e4`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
        if (process.env.PICTURE) {
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          (await import('node:fs')).writeFileSync(
            `${process.env.PICTURE}-${language}.png`,
            Buffer.from(data, 'base64'),
          );
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });
}
