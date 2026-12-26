// @ts-check
// F-181-T62 (owner 2026-12-24: "yes grey queues", grey with the pause sign and no times on the waiting cards): a paused
// queue's head says Paused, its waiting cards say paused in the quiet grey with no time, and the lines to them carry the
// pause sign and no arrow; its running card keeps its look, and so does another queue. A queue above the number is as
// quiet, with its own reason; a batch whose PR lands never says its queue's word. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs), Italian and English, light, dark and Eva, 1440 and 390 px, axe clean. In Chrome (run
// `npm run build` first). Neutral invented data. RIVER_SHOTS=<folder> keeps the pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const WORDS = {
  en: {
    paused: 'Paused',
    card: 'paused',
    over: 'Held',
    overCard: 'held',
    holds: 'holds 2 steps, over the number you set',
    running: 'Running',
  },
  it: {
    paused: 'In pausa',
    card: 'in pausa',
    over: 'Sospesa',
    overCard: 'sospeso',
    holds: 'tiene 2 passi, oltre il numero che hai scelto',
    running: 'In corso',
  },
};
const LOOKS = /** @type {const} */ ([
  ['plain', 'dark'],
  ['plain', 'light'],
  ['eva', 'light'],
  ['eva', 'dark'],
]);
const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a paused queue's waiting cards and lines go quiet (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      later: false,
      // Q-01 is paused with a step running, Q-02 works, Q-03 is paused with nothing running, Q-04 and Q-05 are above the
      // number: one holds two steps, the other is paused, its work done and its PR open.
      batches: [[id(31), id(32)], [id(41), id(42)], [id(51)]],
      implemented: [51],
      prs: [
        {
          repo: 'alpha',
          number: 500,
          status: 'pending',
          checks: { passed: 1, total: 3 },
          failed: [],
          mergedAt: null,
          train: null,
        },
      ],
      setup: (store) => {
        const queues = store.queues();
        queues.setControl(1, 'paused');
        queues.setControl(3, 'paused');
        queues.setControl(5, 'paused');
        queues.progress(5, id(51), { state: 'done', pr: 500 });
        const s = store.forecastSettings().get();
        store.forecastSettings().save({ ...s, queues: 3, runs: (s.runs ?? []).slice(0, 3) });
      },
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const band = (/** @type {string} */ batch) => `${river}.querySelector('bx-batch-band[data-batch-id="${batch}"]')`;
    try {
      await browser(async (b) => {
        const { page, evaluate, until, errors } = b;
        /** A card's badge word, whether it is quiet, and all it says, its labels and hovers too. */
        const card = async (/** @type {string} */ batch) => {
          await until(`!!${band(batch)}`, 10000);
          return /** @type {{ word: string, quiet: boolean, said: string }} */ (
            await evaluate(`(() => { const e = ${band(batch)}; return {
              word: e.querySelector('bx-badge').textContent.trim(),
              quiet: e.hasAttribute('data-quiet'),
              said: [e.textContent, ...[...e.querySelectorAll('[aria-label], [title]')].map((x) => (x.getAttribute('aria-label') ?? '') + ' ' + (x.getAttribute('title') ?? ''))].join(' | '),
            }; })()`)
          );
        };
        const held = async (/** @type {string} */ batch, /** @type {string} */ word) => {
          const c = await card(batch);
          assert.equal(c.word, word, batch);
          assert.equal(c.quiet, true, `${batch} is quiet`);
          assert.doesNotMatch(c.said, /~|\d{2}:\d{2}/, `${batch} says no time`);
        };
        const axe = async (/** @type {string} */ label) => {
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            label,
          );
          assert.deepEqual(await evaluate(textContrast('nerv-river')), [], `contrast, ${label}`);
        };
        const shot = async (/** @type {string} */ name) => {
          if (!process.env.RIVER_SHOTS) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(process.env.RIVER_SHOTS, `${name}-${language}.png`), Buffer.from(data, 'base64'));
        };

        for (const [theme, mode] of LOOKS) {
          const look = `${theme} ${mode}`;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // The first look is a new device's own; the page is then open to keep the next one.
          if (look !== 'plain dark')
            await evaluate(
              `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: '${theme}', mode: '${mode}', accent: 'orange' }))`,
            );
          await fixture.open(b);
          await until(`${river}.querySelectorAll('.bx-rv-head').length === 5`, 10000);
          assert.equal(await evaluate(`document.documentElement.style.colorScheme`), mode, look);
          await until(`${river}.querySelectorAll('.bx-rv-head-quiet').length > 0`, 10000);
          const heads = /** @type {[string | null, string, boolean][]} */ (
            await evaluate(`[...${river}.querySelectorAll('.bx-rv-head')].map((h) => [
              h.querySelector('.bx-rv-head-quiet')?.textContent.trim() ?? null,
              h.textContent.replace(/\\s+/g, ' '),
              [...h.querySelectorAll('.bx-rv-head-quiet .bx-badge')].every((x) => x.scrollWidth <= x.clientWidth),
            ])`)
          );
          assert.deepEqual(
            heads.map(([badge]) => badge),
            [w.paused, null, w.paused, w.over, w.paused],
            look,
          );
          assert.ok(
            heads.every(([, , whole]) => whole),
            `each badge is whole, ${look}`,
          );
          // The badge says it once; above the number the reason stays in full.
          assert.ok(!heads[0]?.[1].includes(w.card), heads[0]?.[1]);
          assert.ok(heads[3]?.[1].includes(w.holds), heads[3]?.[1]);

          // What runs in the paused queue keeps its look; what waits in it is quiet.
          const runs = await card('q1-b1');
          assert.deepEqual([runs.word, runs.quiet], [w.running, false]);
          await held('q1-b2', w.card);
          await held('q3-b1', w.card);
          await held('q4-b1', w.overCard);
          const works = await card('q2-b2');
          assert.equal(works.quiet, false, 'another queue keeps its look');
          assert.match((await card('q2-b1')).said, /\d{2}:\d{2}/, 'and its times');
          const lands = await card('q5-b1');
          assert.equal(lands.quiet, false, 'a landing batch keeps its look');
          assert.notEqual(lands.word, w.card);

          // The lines within a paused queue: no arrow; those of the working one keep theirs.
          const line = (/** @type {string} */ from, /** @type {string} */ to) =>
            `[...${river}.querySelectorAll('[data-line]')].find((l) => l.dataset.line.includes('${from}') && l.dataset.line.includes('${to}'))`;
          await until(`!!${line('q1-b1', 'q1-b2')} && !!${line('q2-b1', 'q2-b2')}`, 10000);
          assert.equal(await evaluate(`${line('q1-b1', 'q1-b2')}.hasAttribute('data-held')`), true);
          assert.equal(await evaluate(`${line('q2-b1', 'q2-b2')}.hasAttribute('data-held')`), false);
          await axe(`${look}, 1440 px`);
          await shot(`river-quiet-${theme}-${mode}-1440`);

          // A phone has no heads: the word stands under the queue's tab.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(
            `${river}.querySelector('.bx-rv-head-phone .bx-rv-head-quiet')?.textContent.trim() === '${w.paused}'`,
            10000,
          );
          await held('q1-b2', w.card);
          await axe(`${look}, 390 px`);
          await shot(`river-quiet-${theme}-${mode}-390`);
        }

        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });
}
