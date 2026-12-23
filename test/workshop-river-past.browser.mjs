// @ts-check
// F-181-T31: the River's past draws each finished batch of NERV's queue store under the landed train that carried its
// PRs (🧱 Bricks RiverBatch train): opening the train's row shows its PRs and its batches in their queue columns; a
// batch whose PRs are in no train stays in the past on its own. On the mock suite's live-shaped fixture
// (test/fixtures/river-mock.mjs, train #71 landed with PRs 66 and 68). Italian and English; axe clean with the train
// open. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { GATE, riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: { done: /2\/2/, head: ['▲ Past · 40 landed', '▲ Past · 1 landed'] },
  it: { done: /2\/2/, head: ['▲ Passato · 40 atterrati', '▲ Passato · 1 atterrato'] },
};

/** Two finished batches: queue A's 12th carried by train #71 (PRs 66 and 68), queue B's 6th by no train. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const step = (/** @type {number} */ n, /** @type {number} */ pr) => ({
    step: `alpha:F-001-T${String(n).padStart(2, '0')}`,
    state: 'done',
    pr,
    note: null,
    updated: at(240),
  });
  return [
    { queue: 1, batch: 12, frozen: at(400), ended: at(230), steps: [step(91, 66), step(92, 68)] },
    { queue: 2, batch: 6, frozen: at(300), ended: at(200), steps: [step(93, 99), step(94, 99)] },
  ];
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's past draws each finished batch under its train (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK, past });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        await until(`!!${river}.querySelector('[data-train-id="alpha#71"] .bx-rv-past-row')`, 10000);
        const train = `${river}.querySelector('[data-train-id="alpha#71"]')`;
        // Folded, the train is one row; opened, it shows its PRs and the batch it carried, in queue A's column.
        assert.equal(await evaluate(`${train}.querySelectorAll('[data-batch-id]').length`), 0);
        await evaluate(`${train}.querySelector('.bx-rv-past-row').click()`);
        await until(`!!${train}.querySelector('[data-batch-id="q1-p12"]')`, 5000);
        const band = `${train}.querySelector('[data-batch-id="q1-p12"]')`;
        assert.match(await evaluate(`${band}.textContent.replace(/\\s+/g, ' ')`), /Q-01·12/);
        assert.match(await evaluate(`${band}.textContent.replace(/\\s+/g, ' ')`), w.done);
        assert.equal(
          await evaluate(`[...${band}.closest('.bx-rv-cols').children].indexOf(${band}.closest('.bx-rv-col'))`),
          0,
          "in queue A's column",
        );
        // Queue B's batch went in no train: it stays in the past, under no train.
        const alone = `${river}.querySelector('[data-zone="past"] [data-batch-id="q2-p6"]')`;
        await until(`!!${alone}`, 5000);
        assert.equal(await evaluate(`!!${alone}.closest('[data-train-id]')`), false);
        assert.match(await evaluate(`${alone}.textContent.replace(/\\s+/g, ' ')`), /Q-02·6/);

        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );
      });
    } finally {
      fixture.close();
    }
  });
}

test(
  "the River's past shows the landed trains of every repository in time order",
  {
    timeout: 180000,
  },
  async () => {
    const train = (
      /** @type {string} */ repo,
      /** @type {number | null} */ number,
      /** @type {string} */ at,
      landed = true,
    ) => ({
      repo,
      number,
      members: [(number ?? 90) - 1],
      checks: landed ? 'passed' : 'running',
      failed: [],
      landed,
      mergedAt: landed ? at : null,
      startedAt: at,
      prs: [{ number: (number ?? 90) - 1, title: 'Invented', checks: 'passed', merged: landed }],
    });
    const fixture = await riverMock({
      language: 'en',
      clock: CLOCK,
      repos: [
        { id: 'alpha', emoji: '🅰', label: 'Alpha' },
        { id: 'beta', emoji: '🅱', label: 'Beta' },
      ],
      landers: [{ repo: 'beta', prs: [89] }],
      // One repository after the other, as the reader answers; first in Beta's, the PRs its lander holds with no train.
      trains: (at) => [
        train('alpha', 71, at(170)),
        train('alpha', 75, at(20)),
        train('beta', null, at(5), false),
        train('beta', 12, at(300)),
        train('beta', 14, at(90)),
      ],
    });
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        const rows = `[...document.querySelectorAll('[data-testid="wg-river"] .bx-rv-past-row')].map((r) => r.closest('[data-train-id]').dataset.trainId)`;
        await fixture.open(b);
        await until(`${rows}.length === 4 && !!document.querySelector('.bx-lb-lander')`, 10000);
        assert.deepEqual(await evaluate(rows), ['beta#12', 'alpha#71', 'beta#14', 'alpha#75']);
        assert.equal(
          await evaluate(`!!document.querySelector('[data-zone="landing"]')`),
          false,
          'its card is on the board',
        );
      });
    } finally {
      fixture.close();
    }
  },
);

// F-181-T47: a batch in no train sits where it ended: before the first train landed after it, also on a day with no
// train of its own, not after the last train of its day.
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a past batch in no train sits in time order between the trains (${language})`,
    { timeout: 180000 },
    async () => {
      const DAY = 24 * 60;
      const train = (/** @type {number} */ number, /** @type {string} */ at) => ({
        repo: 'alpha',
        number,
        members: [number - 1],
        checks: 'passed',
        failed: [],
        landed: true,
        mergedAt: at,
        startedAt: at,
        prs: [{ number: number - 1, title: 'Invented', checks: 'passed', merged: true }],
      });
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        trains: (at) => [train(71, at(2 * DAY)), train(73, at(300)), train(75, at(90))],
        past: (now) => {
          const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
          const batch = (/** @type {number} */ queue, /** @type {number} */ number, /** @type {number} */ ended) => ({
            queue,
            batch: number,
            frozen: at(ended + 60),
            ended: at(ended),
            steps: [{ step: 'alpha:F-001-T93', state: 'done', pr: 99, note: null, updated: at(ended) }],
          });
          return [batch(1, 12, DAY), batch(2, 6, 200)];
        },
      });
      try {
        await browser(async (b) => {
          const { evaluate, until } = b;
          await fixture.open(b);
          const zone = `document.querySelector('[data-testid="wg-river"] [data-zone="past"]')`;
          await until(`!!${zone}?.querySelector('[data-batch-id="q1-p12"]')`, 10000);
          const order = `[...${zone}.querySelectorAll('.bx-rv-past-row, bx-batch-band[data-batch-id]')].map((e) =>
          e.dataset.batchId ?? e.closest('[data-train-id]').dataset.trainId)`;
          assert.deepEqual(await evaluate(order), ['alpha#71', 'q1-p12', 'alpha#73', 'q2-p6', 'alpha#75']);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
          );
        });
      } finally {
        fixture.close();
      }
    },
  );
}

// B-535-T01 (owner 2026-12-23): the past is placed above now without moving it, with no button to open it: the reader
// scrolls up. Its head, with the count, is at the very top of the past.
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`now stays put while the past loads above it, with no button (${language})`, { timeout: 180000 }, async () => {
    let count = 40;
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      past,
      trains: (at) =>
        Array.from({ length: count }, (_, i) => ({
          repo: 'alpha',
          number: 101 + i,
          members: [60 + i],
          checks: 'passed',
          failed: [],
          landed: true,
          mergedAt: at((count - i) * 90),
          startedAt: at((count - i) * 90),
          prs: [{ number: 60 + i, title: 'Invented', checks: 'passed', merged: true }],
        })),
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const zone = `${river}.querySelector('[data-zone="past"]')`;
    const rows = `${river}.querySelectorAll('.bx-rv-past-row').length`;
    const head = `${zone}.querySelector('.bx-rv-past-head')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await page('Page.addScriptToEvaluateOnNewDocument', { source: GATE });
        for (const [width, height] of [
          [1440, 1036],
          [390, 844],
        ]) {
          const mobile = width < 600;
          await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
          count = 40;
          await fixture.open(b, 'landing-zone');
          // Later than the River waits for its first landing read: the past comes on a drawn page.
          await new Promise((done) => setTimeout(done, 1500));
          assert.equal(await evaluate(rows), 0);
          await evaluate('watchNow()');
          await evaluate('letGo()');
          await until(`${rows} === 40`, 15000);
          await new Promise((done) => setTimeout(done, 700));
          const tops = await evaluate('stopNow()');
          assert.ok(tops.length > 10, `frames seen: ${tops.length}`);
          const moved = Math.max(...tops.map((/** @type {number} */ y) => Math.abs(y - tops[0])));
          assert.ok(moved <= 1, `at ${width} px now moved by ${moved} px`);
          assert.ok(
            await evaluate(
              `(() => { const s = ${river}.querySelector('.bx-rv-scroll').getBoundingClientRect(), n = ${river}.querySelector('.bx-rv-now').getBoundingClientRect(); return n.top >= s.top && n.bottom <= s.bottom && n.bottom <= innerHeight; })()`,
            ),
            'now is in view',
          );
          // The rows are the only buttons: nothing opens or closes the past.
          assert.equal(await evaluate(`${head}.querySelectorAll('button').length`), 0);
          const text = `${head}.textContent.replace(/\\s+/g, ' ').trim()`;
          assert.equal(await evaluate(text), WORDS[language].head[0]);
          // Scrolled up as far as it goes, the head is the first thing in the river, over the oldest train.
          await evaluate(`${river}.querySelector('.bx-rv-scroll').scrollTo(0, 0)`);
          await new Promise((done) => setTimeout(done, 300));
          const at = await evaluate(
            `(() => { const top = (e) => e.getBoundingClientRect().top; return { area: top(${river}.querySelector('.bx-rv-scroll')), head: top(${head}), first: Math.min(...[...${zone}.querySelectorAll('.bx-rv-past-row, .bx-rv-dayline, bx-batch-band')].map(top)) }; })()`,
          );
          assert.ok(at.head >= at.area - 1 && at.head < at.first, `the head is at the very top: ${JSON.stringify(at)}`);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            `axe at ${width}`,
          );
        }
        count = 1;
        await fixture.open(b);
        // This tab still holds the landing read back.
        await evaluate('letGo()');
        await until(`${rows} === 1`, 15000);
        assert.equal(await evaluate(`${head}.textContent.replace(/\\s+/g, ' ').trim()`), WORDS[language].head[1]);
      });
    } finally {
      fixture.close();
    }
  });
}
