// @ts-check
// F-238-T11 (the owner, 2026-12-22: "show on each line its one on hover", "will be not legend but motivation"): the
// pointer on a line of the River says why the line is there, in NERV's words: a dependency, a queue's next batch, a
// failed train, a PR sent back, a skipped step, a lander and its train; where NERV has no reason it says so. On a phone
// a tap on the line says it. Each queue's lines have the queue's colour. Italian and English, axe. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
const WORDS = {
  en: {
    needs: /^Q-\d\d·2 waits: F-001-T\d+ needs F-001-T15.*, not done yet$/,
    starts: /^starts when Q-02·1 ends, about \S+/,
    failed: /^#17 failed: browser 3$/,
    back: /^#18 sent back: The empty list has no words$/,
    moved: /^F-001-T13 moved: waits for an answer$/,
    none: /^no reason given$/,
    lander: /^#11: checks 3\/4/,
    train: /^train #12 carries #6, #17$/,
  },
  it: {
    needs: /^Q-\d\d·2 aspetta: F-001-T\d+ ha bisogno di F-001-T15.*, non ancora fatt[oi]$/,
    starts: /^parte quando finisce Q-02·1, circa \S+/,
    failed: /^#17 non passa: browser 3$/,
    back: /^#18 da rifare: The empty list has no words$/,
    moved: /^F-001-T13 spostato: waits for an answer$/,
    none: /^nessun motivo indicato$/,
    lander: /^#11: controlli 3\/4/,
    train: /^il treno #12 porta #6, #17$/,
  },
};
const pr = (/** @type {number} */ number, /** @type {string} */ status, /** @type {object} */ over = {}) => ({
  repo: 'beta',
  number,
  status,
  checks: { passed: 3, total: 4 },
  failed: [],
  mergedAt: null,
  train: null,
  ...over,
});
const member = (/** @type {number} */ number, /** @type {string} */ checks) => ({
  number,
  title: `Invented ${number}`,
  checks,
  merged: false,
});
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;
const TIP = `[...(${RIVER}.querySelector('.bx-rv-tip')?.querySelectorAll('span') ?? [])].map((s) => s.textContent.trim())`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`each line of the River says why it is there (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      repos: [
        { id: 'alpha', emoji: '📡', label: 'Alpha' },
        { id: 'beta', emoji: '🧱', label: 'Beta' },
      ],
      later: false,
      batches: [['beta:F-002-T01', 'beta:F-002-T02', 'beta:F-002-T04', 'beta:F-002-T05']],
      // Every step after the first two batches waits for one of the second queue's: whichever batch takes it.
      dependsOn: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [id(21 + i), [id(15)]])),
      prs: [
        pr(17, 'failed', { failed: ['browser 3'] }),
        pr(6, 'green'),
        pr(11, 'pending'),
        pr(18, 'green', { sentBack: { reason: 'The empty list has no words' } }),
        pr(19, 'green', { sentBack: { reason: null } }),
      ],
      landers: [{ repo: 'beta', prs: [6, 17, 11, 18, 19] }],
      trains: (at) => [
        {
          repo: 'beta',
          number: 12,
          members: [6, 17],
          checks: 'failed',
          failed: [{ name: 'browser 3', url: '' }],
          landed: false,
          mergedAt: null,
          startedAt: at(12),
          prs: [member(6, 'passed'), member(17, 'failed')],
        },
      ],
      setup: (store) => {
        store.queues().progress(2, id(13), { state: 'skipped', note: 'waits for an answer' });
        store.queues().progress(3, 'beta:F-002-T01', { state: 'done', pr: 11 });
        store.queues().progress(3, 'beta:F-002-T02', { state: 'open', pr: 17 });
        store.queues().progress(3, 'beta:F-002-T04', { state: 'open', pr: 18 });
        store.queues().progress(3, 'beta:F-002-T05', { state: 'open', pr: 19 });
      },
    });
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        const size = (/** @type {number} */ width, /** @type {number} */ height) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
        await size(1440, 1400);
        await fixture.open(b);
        await until(`${RIVER}.querySelectorAll('.bx-rv-return').length >= 3`, 15000);
        await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
        await until(`${RIVER}.querySelectorAll('.bx-rv-need').length > 0`, 15000);
        await new Promise((done) => setTimeout(done, 700));
        // The widest font a reader may have, on every machine: the reasons still fit (#2494, cut on Linux only).
        await evaluate(`document.head.append(Object.assign(document.createElement('style'), {
          textContent: '.bx-rv-tip { font-family: Verdana, "DejaVu Sans", sans-serif !important; }' })) ?? true`);
        /** Where a line can be pointed at: a place of it that nothing covers. */
        const place = (/** @type {string} */ line) =>
          evaluate(`(async () => {
            const l = ${line};
            const p = l.querySelector('.bx-wg-hit, .bx-rv-return-hit, .bx-lb-hit');
            p.scrollIntoView({ block: 'center' });
            await new Promise((done) => setTimeout(done, 300));
            for (let i = 1; i < 60; i++) {
              const at = p.getPointAtLength((p.getTotalLength() * i) / 60).matrixTransform(p.getScreenCTM());
              if (document.elementFromPoint(at.x, at.y)?.closest('[data-line]') === l) return { x: at.x, y: at.y };
            }
            return null;
          })()`);
        const says = async (/** @type {string} */ line, /** @type {RegExp} */ why, /** @type {string} */ what) => {
          assert.ok(await evaluate(`!!${line}`), `${what}: drawn`);
          const at = await place(line);
          assert.ok(at, `${what}: can be pointed at`);
          await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
          await until(`${TIP}.length > 0`, 5000);
          const said = await evaluate(TIP);
          const cut = `[...${RIVER}.querySelectorAll('.bx-rv-tip span')].some((s) => s.scrollHeight > s.clientHeight + 1)`;
          assert.equal(await evaluate(cut), false, `${what}: nothing is cut`);
          assert.ok(
            said.some((/** @type {string} */ s) => why.test(s)),
            `${what}: ${said.join(' | ')}`,
          );
        };
        const one = (/** @type {string} */ sel) => `${RIVER}.querySelector('${sel}')`;
        const back = (/** @type {string} */ from, /** @type {string} */ kind, n = 0) =>
          `[...${RIVER}.querySelectorAll('.bx-rv-return[data-kind="${kind}"][data-from="${from}"]')][${n}]`;
        const name = (/** @type {string} */ part) =>
          `[...${RIVER}.querySelectorAll('.bx-wg-line')].find((l) => l.getAttribute('aria-label').includes('F-001-T15'))${part}`;
        await says(name(''), w.needs, 'a dependency');
        await says(one('[data-line="q2-b1->q2-b2"]'), w.starts, 'the next batch of a queue');
        await says(back('beta#12', 'fix'), w.failed, 'a failed train');
        // Two sent back: what the review found first, and of the one with nothing known that no reason is given.
        await says(back('beta', 'fix', 0), w.back, 'a PR sent back');
        await says(back('beta', 'fix', 1), w.none, 'a PR sent back with no finding read');
        await says(back('q2-b1', 'carry'), w.moved, 'a skipped step');
        await says(
          `${RIVER}.querySelector('.bx-lb-arrows [data-arrow="queue"][data-to="beta"]').closest('g')`,
          w.lander,
          'a lander',
        );
        await says(
          `${RIVER}.querySelector('.bx-lb-arrows [data-arrow="train"][data-to="beta"]').closest('g')`,
          w.train,
          'its train',
        );

        // The colour of the queue waited for, as the mark at its name.
        const colours = await evaluate(
          `[...${RIVER}.querySelectorAll('.bx-rv-need')].map((n) => n.dataset.from[1] === n.dataset.colour)`,
        );
        assert.ok(colours.length && colours.every(Boolean), 'each line in its queue’s colour');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
          { violations: [], undecided: [] },
        );

        // A phone: a tap on the line says it, one beside it puts it away.
        await size(390, 844);
        await page('Emulation.setTouchEmulationEnabled', { enabled: true });
        await fixture.open(b);
        const line = one('[data-line^="q1-b1->"]');
        await until(`!!${line}`, 15000);
        await new Promise((done) => setTimeout(done, 700));
        const at = await place(line);
        assert.ok(at, 'on a phone: can be tapped');
        const tap = async (/** @type {{ x: number, y: number }} */ p) => {
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        await tap(at);
        await until(`${TIP}.some((s) => /Q-01·1/.test(s))`, 5000);
        await tap({ x: at.x + 60, y: at.y });
        await until(`${TIP}.length === 0`, 5000);
      });
    } finally {
      fixture.close();
    }
  });
}
