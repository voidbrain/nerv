// @ts-check
// F-238-T08, F-238-T07 (approved drawings docs/design/river-v2/return-lines-1440.png and compact-1440.png, owner
// 2026-12-22): a failed train whose broken PR is known points, with a red dashed line, at the batch with an open step on
// that PR, which says so; with no such batch nothing is drawn or said. A lander and a train stack like a batch, each on
// its own button, kept on the device; Stack all turns all of them. Across the readers and the River, Italian and
// English, axe, 1440 and 390 px. F-241-T08: a PR a review sent back, from gh's list through the Landing zone's reader. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';
import { LandingZoneReader } from '../src/landing-zone.ts';
import { buildComment } from '../tools/post-review.mjs';

const CLOCK = pinClock();
const REPOS = [
  { id: 'alpha', emoji: '📡', label: 'Alpha' },
  { id: 'beta', emoji: '🧱', label: 'Beta' },
];
const WORDS = {
  en: {
    fixing: '↩ fixing 🧱 #17',
    fixed: '#17 fixed in Q-03·1',
    stack: 'Stack',
    unnamed: ['↩ fixing 🧱 Train #12', 'Train #12 fixed in Q-03·1'],
  },
  it: {
    fixing: '↩ sistema 🧱 #17',
    fixed: '#17 si sistema in Q-03·1',
    stack: 'Impila',
    unnamed: ['↩ sistema 🧱 Treno #12', 'Treno #12 si sistema in Q-03·1'],
  },
};
const member = (/** @type {number} */ number, /** @type {string} */ checks) => ({
  number,
  title: `Invented ${number}`,
  checks,
  merged: false,
});
const pr = (/** @type {number} */ number, /** @type {string} */ status, /** @type {string[]} */ failed = []) => ({
  repo: 'beta',
  number,
  status,
  checks: { passed: 3, total: 4 },
  failed,
  mergedAt: null,
  train: null,
});

/**
 * The River with a failed train of two PRs; `fixed`: whether an open step of Q-03's batch is on the broken one, or on
 * both, when neither fails the train's check on its own.
 */
const river = (/** @type {'en' | 'it'} */ language, /** @type {boolean | 'both'} */ fixed) =>
  riverMock({
    language,
    clock: CLOCK,
    repos: REPOS,
    later: false,
    batches: [['beta:F-002-T01', 'beta:F-002-T02', 'beta:F-002-T04']],
    prs: [fixed === 'both' ? pr(17, 'green') : pr(17, 'failed', ['browser 3']), pr(6, 'green'), pr(11, 'pending')],
    landers: [{ repo: 'beta', prs: [6, 17, 11] }],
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
      store.queues().progress(3, 'beta:F-002-T01', { state: 'done', pr: 17 });
      if (fixed) store.queues().progress(3, 'beta:F-002-T02', { state: 'open', pr: 17 });
      if (fixed === 'both') store.queues().progress(3, 'beta:F-002-T04', { state: 'open', pr: 6 });
    },
  });
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;
const BOARD = `document.querySelector('[data-testid="rv-board"]')`;
const lines = `[...${RIVER}.querySelectorAll('.bx-rv-return')].map((g) => [g.dataset.kind, g.dataset.from, g.dataset.to])`;
const said = `[...${RIVER}.querySelectorAll('.bx-bb-return')].map((p) => [p.closest('[data-batch-id]').dataset.batchId, p.textContent.replace(/\\s+/g, ' ').trim()])`;
const settle = () => new Promise((done) => setTimeout(done, 700));

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a failed train points at the batch that fixes its PR; its cards stack (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const fixture = await river(language, true);
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          const size = (/** @type {number} */ width, /** @type {number} */ height) =>
            page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
          const axe = async (/** @type {string} */ where) =>
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe ${where}`,
            );
          await size(1440, 1100);
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          await until(`${RIVER}.querySelectorAll('.bx-rv-return').length > 0`, 15000);
          assert.deepEqual(await evaluate(lines), [['fix', 'beta#12', 'q3-b1']]);
          assert.deepEqual(await evaluate(said), [['q3-b1', w.fixing]]);
          assert.ok(
            (await evaluate(`${BOARD}.textContent.replace(/\\s+/g, ' ')`)).includes(w.fixed),
            'said on the train',
          );
          await axe('at 1440');

          // F-238-T07: compact at first; a card's own button, named in the page's words, opens it alone, kept on the device.
          const card = (/** @type {string} */ sel) => `${BOARD}.querySelector('${sel} .bx-lb-stack')`;
          const pressed = `[${card('[data-row="landers"]')}, ${card('[data-train-id="beta#12"]')}].map((x) => x.getAttribute('aria-pressed')).join()`;
          const all = `document.querySelector('[data-testid="rv-stack-all"]')`;
          assert.equal(await evaluate(pressed), 'false,false');
          assert.equal(await evaluate(`${all}.getAttribute('aria-pressed')`), 'false');
          assert.equal(await evaluate(`${RIVER}.querySelectorAll('.bx-bb-stack').length`), 0, 'the batches too');
          assert.match(
            await evaluate(`${card('[data-train-id="beta#12"]')}.getAttribute('aria-label')`),
            new RegExp('^' + w.stack),
          );
          assert.ok((await evaluate(`${BOARD}.querySelectorAll('.bx-lb-chip').length`)) > 0);
          await evaluate(`${card('[data-row="landers"]')}.click()`);
          await until(`${pressed} === 'true,false' && ${BOARD}.querySelectorAll('.bx-lb-chip').length === 0`, 5000);
          await fixture.open(b);
          await until(`!!${BOARD}?.querySelector('.bx-lb-stack')`, 15000);
          assert.equal(await evaluate(pressed), 'true,false', 'kept on the device');
          // Stack all is pressed once every card is open; pressed again, all are compact.
          await evaluate(`${all}.click()`);
          await until(`${pressed} === 'true,true' && ${all}.getAttribute('aria-pressed') === 'true'`, 5000);
          assert.ok((await evaluate(`${RIVER}.querySelectorAll('.bx-bb-stack').length`)) > 0, 'the batches too');
          await settle();
          await evaluate(AXE_SOURCE);
          await axe('open');
          await evaluate(`${all}.click()`);
          await until(`${pressed} === 'false,false' && ${all}.getAttribute('aria-pressed') === 'false'`, 5000);
          await settle();
          await evaluate(AXE_SOURCE);
          await axe('compact');
          assert.deepEqual(await evaluate(lines), [['fix', 'beta#12', 'q3-b1']], 'the line follows the compact cards');
          // The phone draws one queue at a time: the words say what a line cannot.
          await size(390, 844);
          await until(`${BOARD}?.dataset.phone === ''`, 15000);
          await settle();
          assert.ok(
            (await evaluate(`${BOARD}.textContent.replace(/\\s+/g, ' ')`)).includes(w.fixed),
            'said on the phone',
          );
          await axe('at 390');
          assert.equal(
            await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),
            true,
          );
        });
      } finally {
        fixture.close();
      }
    },
  );
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a failed train whose broken PR is not known names no PR (${language})`, { timeout: 180000 }, async () => {
    const [fixing, fixed] = WORDS[language].unnamed;
    const fixture = await river(language, 'both');
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1100,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await fixture.open(b);
        await until(`${RIVER}?.querySelectorAll('.bx-rv-return').length > 0`, 15000);
        assert.deepEqual(await evaluate(lines), [['fix', 'beta#12', 'q3-b1']]);
        assert.deepEqual(await evaluate(said), [['q3-b1', fixing]]);
        assert.ok((await evaluate(`${BOARD}.textContent.replace(/\\s+/g, ' ')`)).includes(fixed), 'said on the train');
        assert.match(
          await evaluate(`${RIVER}.querySelector('.bx-rv-return').getAttribute('aria-label')`),
          new RegExp(fixing.slice(-9)),
        );
        await settle();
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

test('with no batch known to fix it, the failed train says nothing', { timeout: 180000 }, async () => {
  const fixture = await river('en', false);
  try {
    await browser(async (b) => {
      await fixture.open(b);
      await b.until(`!!${BOARD}?.querySelector('[data-train-id="beta#12"]')`, 15000);
      await settle();
      assert.deepEqual(await b.evaluate(lines), []);
      assert.deepEqual(await b.evaluate(said), []);
      assert.doesNotMatch(await b.evaluate(`${BOARD}.textContent`), /nobody|fixed in/);
    });
  } finally {
    fixture.close();
  }
});

/** F-241-T08: gh's row of a PR, sent back by the repository's own account when it has a finding. */
const row = (/** @type {number} */ number, /** @type {string | null} */ finding, at = 'b'.repeat(40)) => ({
  number,
  title: `Invented ${number}`,
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  headRefOid: at,
  headRefName: `coding/${number}`,
  mergedAt: null,
  createdAt: '2030-01-07T08:00:00Z',
  statusCheckRollup: [
    { name: 'unit', status: finding ? 'COMPLETED' : 'IN_PROGRESS', conclusion: finding ? 'SUCCESS' : '' },
  ],
  reviewDecision: '',
  comments: finding
    ? [
        {
          authorAssociation: 'OWNER',
          body: buildComment({
            verdict: 'CHANGES',
            head: at,
            kind: 'design',
            findings: `Changes needed.\n1. ${finding}`,
          }),
        },
      ]
    : [],
});
const SENT = {
  en: {
    fixing: '↩ fixing 🧱 #65',
    fixed: '#65 fixed in Q-03·1',
    nobody: '#58 sent back · not in a queue',
    outside: '#59 being fixed outside the queues',
  },
  it: {
    fixing: '↩ sistema 🧱 #65',
    fixed: '#65 si sistema in Q-03·1',
    nobody: '#58 da rifare · in nessuna coda',
    outside: '#59 si sistema fuori dalle code',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a PR sent back points at the batch that has its step, or says that no queue has it (${language})`,
    { timeout: 180000 },
    async () => {
      const w = SENT[language];
      const reader = new LandingZoneReader(
        () =>
          JSON.stringify([
            row(41, null),
            row(65, 'The list is empty.'),
            row(58, 'The menu closes too soon.'),
            row(59, 'The menu has no name.'),
          ]),
        undefined,
        (repo) => (repo === 'beta' ? { prs: [41, 65], since: '2030-01-07T08:30:00Z' } : null),
      );
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        repos: REPOS,
        later: false,
        batches: [['beta:F-002-T01', 'beta:F-002-T02', 'beta:F-002-T04']],
        openPrs: { 'beta:F-002-T02': [65], 'beta:F-002-T09': [58] },
        // F-238-T08: an agent outside NERV works on #59, whose step is in no queue.
        setup: (store) => store.outsideAgents().start('beta:F-002-T08', 'fixes the menu', 59),
        landingRead: () => reader.read({ allowlist: () => ['beta'], solution: async () => ['beta'] }),
      });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          for (const width of [1440, 390]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 1000,
              deviceScaleFactor: 1,
              mobile: width < 600,
            });
            await fixture.open(b);
            await until(
              `(${BOARD}?.textContent ?? '').replace(/\\s+/g, ' ').includes(${JSON.stringify(w.nobody)})`,
              15000,
            );
            await settle();
            const board = await evaluate(`${BOARD}.textContent.replace(/\\s+/g, ' ')`);
            assert.ok(board.includes(w.fixed), board);
            assert.ok(board.includes(w.outside), board);
            assert.ok(!board.includes('The menu'), 'the reason is the line’s own, not on the card');
            if (width === 1440) {
              assert.deepEqual(await evaluate(lines), [['fix', 'beta', 'q3-b1']]);
              assert.deepEqual(await evaluate(said), [['q3-b1', w.fixing]]);
            }
            await evaluate(AXE_SOURCE);
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe at ${width}`,
            );
            if (process.env.RIVER_SHOTS) {
              const { data } = await page('Page.captureScreenshot', { format: 'png' });
              writeFileSync(
                `${process.env.RIVER_SHOTS}/sent-back-${language}-${width}.png`,
                Buffer.from(data, 'base64'),
              );
            }
          }
        });
      } finally {
        fixture.close();
      }
    },
  );
}
