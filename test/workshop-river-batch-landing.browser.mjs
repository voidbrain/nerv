// @ts-check
// F-238-T02: a batch whose steps are done but whose PRs wait says so (owner 2026-12-17: "the finished are finished but
// waiting to merge? what is their situation? how many checks done/to do? put some loaders or the hand emoji to show
// waiting"): its card is Waiting, not Finished, and says "Steps finished" apart from its landing line (waiting for
// review, checks passed of total with ⏳, sent back with ✋) with the train that carries its PRs; its panel shows the two
// lines and links that train. F-238-T03: each done step's tick names its PR and the PR's state. On the mock suite's live-shaped fixture (test/fixtures/river-mock.mjs): queue B's batch
// does three steps with PRs (one green in train #78, one with 9 of 14 checks, one a draft) and skips the rest.
// Italian and English, axe at 1440 and 390 px. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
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
const PRS = [
  landing(81, 'green', { train: 78, reviewed: 'approved' }),
  landing(82, 'pending', { checks: { passed: 9, total: 14 } }),
  landing(83, 'draft'),
  landing(84, 'merged'),
];
/** Queue B's batch before: one step, its PR merged. */
const past = (/** @type {number} */ now) => {
  const at = (/** @type {number} */ min) => new Date(now - min * 60_000).toISOString();
  const steps = [{ step: id(90), state: 'done', pr: 84, note: null, updated: at(240) }];
  return [{ queue: 2, batch: 0, frozen: at(400), ended: at(230), steps }];
};

const WORDS = {
  en: {
    waiting: 'waiting',
    finished: 'Steps finished',
    line: '1 PR checks 9/14 ⏳ · 1 sent back ✋ · 1 approved ✓',
    train: 'Train #78',
    newTab: 'opens in a new tab',
    prs: ['PR #81: checks passed', 'PR #82: checks 9/14', 'PR #83: sent back'],
    merged: 'PR #84: merged',
  },
  it: {
    waiting: 'in attesa',
    finished: 'Passi finiti',
    line: '1 PR con controlli 9/14 ⏳ · 1 da rifare ✋ · 1 approvata ✓',
    train: 'Treno #78',
    newTab: 'si apre in una nuova scheda',
    prs: ['PR #81: controlli superati', 'PR #82: controlli 9/14', 'PR #83: da rifare'],
    merged: 'PR #84: in main',
  },
};

/** @param {import('../src/store.ts').Store} store */
function setup(store) {
  const q = store.queues();
  q.progress(2, id(11), { state: 'done', pr: 81 });
  q.progress(2, id(12), { state: 'done', pr: 82 });
  q.progress(2, id(13), { state: 'done', pr: 83 });
  for (let n = 14; n <= 20; n++) q.progress(2, id(n), { state: 'skipped', note: 'later' });
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a batch card says its steps finished apart from its landing (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    // No train is drawn: the landing line links GitHub; the case below opens a drawn one's panel.
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      past,
      setup,
      prs: PRS,
      implemented: [11, 12, 13],
      trains: () => [],
    });
    const river = `document.querySelector('[data-testid="wg-river"]')`;
    const b2 = `${river}.querySelector('[data-batch-id="q2-b1"]')`;
    const panel = `document.querySelector('[data-testid="rv-landing"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await fixture.open(b);
        await evaluate(AXE_SOURCE);
        const text = (/** @type {string} */ el) => evaluate(`${el}.textContent.replace(/\\s+/g, ' ').trim()`);
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          // On the phone the River shows one queue at a time: Q-02's tab.
          const tab = `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === 'Q-02')`;
          if (width < 600) {
            await until(`!!${tab}`, 10000);
            await evaluate(`${tab}.click()`);
          }
          // F-181-T53 (owner 2026-12-19, "keep the band notes"): stacked, the band keeps its note line
          // (🧱 Bricks stackedNote).
          if (width === 1440) {
            await stackAll({ evaluate, until });
            await until(
              `(${b2}?.querySelector('.bx-bb-note')?.textContent ?? '').includes(${JSON.stringify(w.line)})`,
              15000,
            );
          }
          // Then fold every queue to read the batch's lines and open its panel.
          await evaluate(
            `(() => { const all = document.querySelector('[data-testid="rv-stack-all"]'); if (all?.getAttribute('aria-pressed') === 'true') all.click(); })()`,
          );
          // The landing arrives after the first draw: wait for queue B's batch to say its line.
          await until(
            `(${b2}?.querySelector('.bx-bb-note')?.textContent ?? '').includes(${JSON.stringify(w.line)})`,
            15000,
          );
          // Waiting, never Finished, while a PR waits; the steps line apart from the landing line, with the train.
          assert.equal(await text(`${b2}.querySelector('bx-badge')`), w.waiting);
          // On a line of its own, above the landing line (🧱 Bricks:F-033-T70).
          assert.equal(await text(`${b2}.querySelector('.bx-bb-note-lead')`), w.finished);
          const note = await text(`${b2}.querySelector('.bx-bb-note')`);
          assert.ok(note.startsWith(w.line), note);
          assert.ok(note.endsWith(w.train), note);
          assert.ok(
            await evaluate(
              `${b2}.querySelector('.bx-bb-note-lead').getBoundingClientRect().bottom <= ${b2}.querySelector('.bx-bb-note').getBoundingClientRect().top + 1`,
            ),
            'the steps line stands above the landing line',
          );
          // F-238-T03: a done step's tick names its PR and the PR's state, on hover and to a screen reader; a skipped
          // step has no PR to name. The batch before says its PR merged.
          const ticks = await evaluate(
            `[...${b2}.querySelectorAll('.bx-bb-tick')].map((t) => [t.getAttribute('aria-label'), t.getAttribute('title')])`,
          );
          assert.equal(ticks.length, 10);
          w.prs.forEach((line, i) => assert.ok(ticks[i][0].endsWith(`, ${line}`), `${ticks[i][0]}: ${line}`));
          for (const [name, title] of ticks) assert.equal(title, name);
          assert.ok(
            ticks.slice(3).every(([name]) => !name.includes('PR #')),
            JSON.stringify(ticks),
          );
          const before = await evaluate(
            `${river}.querySelector('[data-batch-id="q2-p0"] .bx-bb-tick')?.getAttribute('aria-label') ?? ''`,
          );
          assert.ok(before.endsWith(`, ${w.merged}`), before);
          // The batch panel: the two lines, and the landing line links the train in a new tab.
          await evaluate(`${b2}.querySelector('button.bx-bb').click()`);
          await until(`!!${panel}`, 5000);
          const lines = await evaluate(
            `[...${panel}.querySelectorAll('p')].map((p) => p.textContent.replace(/\\s+/g, ' ').trim())`,
          );
          assert.equal(lines.length, 2);
          assert.equal(lines[0], w.finished);
          assert.ok(lines[1].startsWith(w.line), lines[1]);
          const link = await evaluate(
            `(() => { const a = ${panel}.querySelector('a'); return [a.getAttribute('href'), a.target, a.rel, a.textContent.replace(/\\s+/g, ' ').trim()]; })()`,
          );
          assert.deepEqual(link, [
            'https://github.com/voidbrain/alpha/pull/78',
            '_blank',
            'noopener',
            `${w.train} (${w.newTab})`,
          ]);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            `axe at ${width}`,
          );
          await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await until(`!${panel}`, 5000);
        }
      });
    } finally {
      fixture.close();
    }
  });
}

// F-238-T02: with the train on the River, the landing line opens the train's own panel in the column, not GitHub.
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the batch panel opens its train's panel (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK, setup, prs: PRS, implemented: [11, 12, 13] });
    const b2 = `document.querySelector('[data-testid="wg-river"] [data-batch-id="q2-b1"]')`;
    const panel = `document.querySelector('[data-testid="rv-landing"]')`;
    const train = `document.querySelector('[data-testid="rv-train-panel"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await fixture.open(b);
        await evaluate(AXE_SOURCE);
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          if (width < 600) {
            const tab = `[...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent.trim() === 'Q-02')`;
            await until(`!!${tab}`, 10000);
            await evaluate(`${tab}.click()`);
          }
          await until(`(${b2}?.querySelector('.bx-bb-note')?.textContent ?? '').includes('#78')`, 15000);
          await evaluate(`${b2}.querySelector('button.bx-bb').click()`);
          const open = `${panel}?.querySelector('button')`;
          await until(`!!${open}`, 5000);
          assert.equal(await evaluate(`${open}.textContent.trim()`), w.train);
          assert.equal(await evaluate(`!!${panel}.querySelector('a')`), false, 'no link to GitHub beside it');
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
            `axe at ${width}`,
          );
          await evaluate(`${open}.click()`);
          await until(`!!${train} && !${panel}`, 5000);
          // F-261-T02: beside the River the landing is a panel of the dock, which gives its own bar the focus.
          const place = `(${train}.closest('[data-panel="train"]') ?? ${train})`;
          assert.match(await evaluate(`${train}.textContent`), /#78[^]*#76/, 'the train and its PRs');
          await until(`${place}.contains(document.activeElement)`, 5000);
          await evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          // The focus goes back to the batch the train was opened from.
          await until(`!${train} && !!${b2}?.contains(document.activeElement)`, 5000);
        }
      });
    } finally {
      fixture.close();
    }
  });
}

// Review of #1885: the status comes from what was read. With the step landings not served, the batch keeps its
// Finished and says nothing about its PRs: an unread PR never makes it wait.
test('a batch whose landings cannot be read keeps Finished', { timeout: 180000 }, async () => {
  const fixture = await riverMock({ language: 'en', clock: CLOCK, setup, prs: PRS, implemented: [11, 12, 13] });
  const b2 = `document.querySelector('[data-testid="wg-river"] [data-batch-id="q2-b1"]')`;
  try {
    await browser(async (b) => {
      const { evaluate, until, page } = b;
      await page('Network.enable', {});
      await page('Network.setBlockedURLs', { urls: ['*step-landings*'] });
      await fixture.open(b);
      await until(`(${b2}?.querySelector('bx-badge')?.textContent ?? '').trim() === 'Finished'`, 15000);
      // Past the next live read too: still Finished, with no landing line.
      await new Promise((r) => setTimeout(r, 3000));
      assert.equal(await evaluate(`${b2}.querySelector('bx-badge').textContent.trim()`), 'Finished');
      assert.doesNotMatch(await evaluate(`${b2}.textContent`), /Steps finished|waiting for review|not read/);
      await evaluate(`${b2}.querySelector('button.bx-bb').click()`);
      await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
      assert.equal(await evaluate(`!!document.querySelector('[data-testid="rv-landing"]')`), false);
    });
  } finally {
    fixture.close();
  }
});
