// @ts-check
// F-238-T04: the River's landing area as the drawing the owner approved (docs/design/river-v2/matrix-1440.png,
// 2026-12-22): above the now line one lander card per repository, as wide as a queue column, with the PRs it waits on,
// their queue and why; its trains right above it, the one nearest landing on top, or why there is none; arrows up from
// the queues; no Landing zone. F-241-T03: a PR's line says its review too. Three repositories and four queues on the mock suite's fixture. Italian and English, axe.
// In Chrome (run `npm run build` first). RIVER_SHOTS=<folder> keeps the pictures. Neutral invented data.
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
const REPOS = [
  // 𖣂 is a letter, not an emoji: axe's label-content-name-mismatch reads it as a word the card's name lacks.
  { id: 'alpha', emoji: SHOTS ? '𖣂' : '📡', label: 'NERV' },
  { id: 'beta', emoji: '🧱', label: 'Bricks' },
  { id: 'gamma', emoji: '🦺', label: 'Harness' },
  { id: 'delta', emoji: '🚦', label: 'Coordinator' },
];
const TITLES = [
  'Read the queue heads',
  'Keep the train times',
  'Check the phone layout',
  'Queue heads read the running agents',
  'Calendar shows the nights',
  'Confirm the new layout',
  'Index keeps the past batches',
];
const step = (/** @type {string} */ repo, /** @type {number} */ n) =>
  `${repo}:F-00${REPOS.findIndex((r) => r.id === repo) + 1}-T${String(n).padStart(2, '0')}`;
const pr = (/** @type {string} */ repo, /** @type {number} */ number, /** @type {string} */ status, over = {}) => ({
  repo,
  number,
  status,
  checks: { passed: 14, total: 14 },
  failed: [],
  mergedAt: null,
  train: null,
  ...over,
});
const PRS = [
  pr('alpha', 41, 'pending', { checks: { passed: 9, total: 14 }, reviewed: 'approved' }),
  pr('alpha', 65, 'draft'),
  pr('alpha', 67, 'green', { review: 'required' }),
  pr('beta', 11, 'pending', { checks: { passed: 5, total: 11 } }),
  pr('beta', 13, 'green', { reviewed: 'outdated' }),
  pr('beta', 17, 'failed', {
    failed: ['browser 3'],
    runs: [{ name: 'browser 3', url: 'https://github.com/voidbrain/beta/actions/runs/7/job/8' }],
  }),
  pr('gamma', 68, 'pending', { checks: { passed: 2, total: 4 } }),
  pr('gamma', 70, 'pending', { checks: { passed: 1, total: 4 } }),
];
const LANDERS = [
  { repo: 'alpha', prs: [64, 7, 44, 41, 65, 67] },
  { repo: 'beta', prs: [6, 17, 11, 13] },
  { repo: 'gamma', prs: [68, 70] },
];
const jobs = (/** @type {number} */ passed, /** @type {number} */ total, last = 'running') =>
  Array.from({ length: total }, (_, i) => ({
    name: `check ${i + 1}`,
    state: i < passed ? 'passed' : i === passed ? last : 'queued',
    url: '',
  }));
const member = (/** @type {number} */ number, /** @type {string} */ checks, merged = false) => ({
  number,
  title: `Invented ${number}`,
  checks,
  merged,
});
const train = (/** @type {string} */ repo, /** @type {number} */ number, /** @type {any[]} */ prs, over = {}) => ({
  repo,
  number,
  members: prs.map((p) => p.number),
  checks: 'running',
  failed: [],
  landed: false,
  mergedAt: null,
  startedAt: null,
  prs,
  ...over,
});
// gh lists the newest first: the board puts #69, nearest landing, on top.
const TRAINS = (/** @type {(min: number) => string} */ at) => [
  train('alpha', 63, [member(61, 'passed', true), member(62, 'passed', true)], {
    checks: 'passed',
    landed: true,
    mergedAt: at(18),
    startedAt: at(50),
  }),
  train('alpha', 71, [member(7, 'running'), member(44, 'running')], { startedAt: at(4), jobs: jobs(3, 14) }),
  train('alpha', 69, [member(64, 'passed')], { startedAt: at(20), jobs: jobs(12, 14) }),
  train('beta', 12, [member(6, 'passed'), member(17, 'failed')], {
    checks: 'failed',
    startedAt: at(12),
    failed: [{ name: 'browser 3', url: 'https://github.com/voidbrain/beta/actions/runs/7/job/8' }],
    jobs: jobs(8, 11, 'failed'),
  }),
];
const WORDS = {
  en: {
    landers: [
      [
        `${REPOS[0].emoji} NERV lander`,
        '#41 Q-01 checks 9/14 · approved ✓',
        '#65 Q-03 sent back',
        '#67 Q-04 needs review',
      ],
      ['🧱 Bricks lander', '#11 Q-04 checks 5/11', '#13 Q-04 review out of date'],
      ['🦺 Harness lander', '#68 Q-03 checks 2/4', '#70 Q-03 checks 1/4'],
    ],
    trains: [
      [
        `${REPOS[0].emoji} Train #69 details checks 12/14 · ~HH:MM`,
        `${REPOS[0].emoji} Train #71 details checks 3/14 · ~HH:MM`,
      ],
      ['🧱 Train #12 details 1 check failed'],
      ['No train yet 2 PRs wait for their checks'],
    ],
  },
  it: {
    landers: [
      [
        `${REPOS[0].emoji} Lander NERV`,
        '#41 Q-01 controlli 9/14 · approvata ✓',
        '#65 Q-03 da rifare',
        '#67 Q-04 da rivedere',
      ],
      ['🧱 Lander Bricks', '#11 Q-04 controlli 5/11', '#13 Q-04 revisione superata'],
      ['🦺 Lander Harness', '#68 Q-03 controlli 2/4', '#70 Q-03 controlli 1/4'],
    ],
    trains: [
      [
        `${REPOS[0].emoji} Treno #69 dettagli controlli 12/14 · ~HH:MM`,
        `${REPOS[0].emoji} Treno #71 dettagli controlli 3/14 · ~HH:MM`,
      ],
      ['🧱 Treno #12 dettagli 1 controllo fallito'],
      ['Ancora nessun treno 2 PR aspettano i controlli'],
    ],
  },
};

const FAILED_SAID = { en: 'failed checks:', it: 'controlli falliti:' };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River draws landers over the queues and trains over their lander (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        prs: PRS,
        landers: LANDERS,
        trains: TRAINS,
        repos: REPOS,
        titles: TITLES,
        batches: [
          [
            step('gamma', 1),
            step('gamma', 2),
            step('alpha', 40),
            step('gamma', 3),
            step('gamma', 4),
            step('alpha', 41),
          ],
          [step('beta', 1), step('beta', 2), step('alpha', 42), step('beta', 3), step('beta', 4)],
        ],
        later: false,
        setup: (store) => {
          const done = (/** @type {number} */ q, /** @type {string} */ s, /** @type {number} */ n) =>
            store.queues().progress(q, s, { state: 'done', pr: n });
          done(1, step('alpha', 1), 41);
          done(1, step('alpha', 2), 64);
          done(2, step('alpha', 11), 7);
          done(3, step('gamma', 1), 68);
          done(3, step('gamma', 2), 70);
          done(3, step('alpha', 40), 65);
          done(4, step('beta', 1), 11);
          done(4, step('beta', 2), 13);
          done(3, step('alpha', 41), 44);
          done(4, step('alpha', 42), 67);
          done(4, step('beta', 4), 17);
        },
      });
      const board = `document.querySelector('[data-testid="rv-board"]')`;
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          const size = (/** @type {number} */ width, /** @type {number} */ height) =>
            page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
          await size(1440, 1300);
          await fixture.open(b);
          await evaluate(AXE_SOURCE);
          await until(`${board}?.querySelectorAll('[data-row="landers"]').length === 3`, 15000);
          await stackAll({ evaluate, until });
          await new Promise((done) => setTimeout(done, 500));
          const shot = async (/** @type {string} */ name) => {
            if (SHOTS)
              writeFileSync(
                join(SHOTS, `finished-${language}-${name}.png`),
                Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
              );
          };
          await shot('1440');
          const texts = await evaluate(`(() => {
          const say = (e) => [...e.querySelectorAll('a .bx-sr-only')].reduce((t, x) => t.replace(x.textContent, ''), e.textContent).replace(/\\s+/g, ' ').trim();
          return [...${board}.querySelectorAll('.bx-lb-repo')].map((r) => ({
            lander: [say(r.querySelector('[role="heading"]')), ...[...r.querySelectorAll('[data-row="landers"] li')].map(say)],
            trains: [...r.querySelectorAll('.bx-lb-train .bx-lb-head, [data-empty]')].map(say),
          }));
        })()`);
          assert.deepEqual(
            texts.map((/** @type {any} */ r) => r.lander),
            w.landers,
          );
          // The clock ticks: the expected merges are read by their distance, 16 minutes as their starts.
          const merges = JSON.stringify(texts).match(/~\d\d:\d\d/g) ?? [];
          const [first, second] = merges.map((m) => Number(m.slice(1, 3)) * 60 + Number(m.slice(4)));
          assert.equal((second ?? NaN) - (first ?? NaN), 16, merges.join());
          assert.deepEqual(
            texts.map((/** @type {any} */ r) =>
              r.trains.map((/** @type {string} */ x) => x.replace(/~\d\d:\d\d/, '~HH:MM')),
            ),
            w.trains,
          );
          assert.equal(await evaluate(`!!document.querySelector('[data-zone="landing"]')`), false, 'no Landing zone');
          // Each PR opens on GitHub; a failed one names its check, which opens its run.
          assert.deepEqual(
            await evaluate(
              `(() => { const li = ${board}.querySelector('[data-repo="beta"] [data-row="trains"] li:last-child'); return [li.querySelector('a').href, li.querySelector('.bx-lb-word').title, li.querySelector('.bx-lb-word a').href]; })()`,
            ),
            [
              'https://github.com/voidbrain/beta/pull/17',
              FAILED_SAID[language] + ' browser 3',
              'https://github.com/voidbrain/beta/actions/runs/7/job/8',
            ],
          );
          // Its meter counts the train's CI jobs, in words too (F-181-T50), and has room for them.
          const meters = `[...${board}.querySelectorAll('bx-meter')].map((m) => [m.getAttribute('aria-label'), m.getAttribute('aria-valuenow'), m.getAttribute('aria-valuemax'), m.getAttribute('aria-valuetext'), m.getBoundingClientRect().width > 40])`;
          const said = language === 'it' ? 'controlli' : 'checks';
          const name = language === 'it' ? 'Treno' : 'Train';
          const alpha = [
            [`${name} #69`, '12', '14', `${said} 12/14`, true],
            [`${name} #71`, '3', '14', `${said} 3/14`, true],
          ];
          assert.deepEqual(await evaluate(meters), [...alpha, [`${name} #12`, '8', '11', `${said} 8/11`, true]]);
          // Owner 2026-12-22, on real data: nothing that matters is cut, a card says its step's ID without the project
          // its icon stands for (the hover and the accessible name say it), and no words stand over a batch.
          const cut = `[...document.querySelectorAll('[data-testid="wg-river"] :is([data-batch-id$="-b1"] .bx-bb-meta, .bx-sc-meta-text, [data-row="landers"] .bx-lb-head > *)')].filter((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().right > e.getBoundingClientRect().right + 0.1; })`;
          // A lander's name alone may give way to its count (🧱 Bricks, beside the Stack button); its hover says it whole.
          const lost = `${cut}.filter((e) => !(e.matches('.bx-lb-name') && e.textContent.replace(/\\s+/g, ' ').trim().endsWith(e.title))).map((e) => e.textContent.trim())`;
          assert.deepEqual(await evaluate(lost), [], 'cut');
          const cards = await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-river"] [data-batch-id="q3-b1"] bx-step-card button')].map((c) => [c.querySelector('.bx-sc-id').textContent.trim(), c.title.split(' ')[0], c.getAttribute('aria-label').split(' · ')[0]])`,
          );
          assert.deepEqual(
            cards.find((/** @type {string[]} */ c) => c[0] === 'F-003-T03'),
            ['F-003-T03', 'Harness:F-003-T03', 'Harness'],
          );
          assert.equal(await evaluate(`!!document.querySelector('[data-lands-for]')`), false);
          // Each arrow is at least 3:1 against the page.
          const contrast = await evaluate(`(() => {
            const paint = (c) => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
            const light = (c) => { const [r, g, b] = paint(c).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
            const page = light(getComputedStyle(document.documentElement).getPropertyValue('--panel'));
            return [...${board}.querySelectorAll('svg path[data-arrow]')].map((p) => getComputedStyle(p).stroke).filter((c) => c !== 'none').map((c) => { const l = light(c); return (Math.max(l, page) + 0.05) / (Math.min(l, page) + 0.05); });
          })()`);
          assert.ok(contrast.length > 0 && Math.min(...contrast) >= 3, JSON.stringify(contrast));
          // Bottom up: queue heads, the now line, landers as wide as and over a queue column, trains over their lander.
          const at = await evaluate(`(() => {
            const box = (e) => { const b = e.getBoundingClientRect(); return { left: Math.round(b.left), width: Math.round(b.width), top: b.top, bottom: b.bottom }; };
            const river = document.querySelector('[data-testid="wg-river"] bx-river');
            return {
              heads: [...river.querySelectorAll('.bx-rv-head')].map(box),
              now: box(river.querySelector('.bx-rv-now')),
              landers: [...${board}.querySelectorAll('[data-row="landers"]')].map(box),
              trains: [...${board}.querySelectorAll('[data-row="trains"]')].map(box),
            };
          })()`);
          for (const [i, lander] of at.landers.entries()) {
            assert.deepEqual([lander.left, lander.width], [at.heads[i].left, at.heads[i].width], `lander ${i + 1}`);
            assert.equal(at.trains[i].left, lander.left);
            assert.ok(at.trains[i].bottom < lander.top, 'its trains are over it');
            assert.ok(lander.bottom < at.now.top && at.now.bottom <= at.heads[i].top + 1, 'over the now line');
          }
          // Queue to lander, many to many.
          assert.deepEqual(
            await evaluate(
              `[...${board}.querySelectorAll('[data-arrow="queue"]')].map((a) => a.dataset.from + '>' + a.dataset.to).sort()`,
            ),
            ['Q-01>alpha', 'Q-02>alpha', 'Q-03>alpha', 'Q-03>gamma', 'Q-04>alpha', 'Q-04>beta'],
          );
          const axe = async (/** @type {string} */ where) =>
            assert.deepEqual(
              await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
              { violations: [], undecided: [] },
              `axe ${where}`,
            );
          if (!SHOTS) await axe('at 1440');
          // A train's name opens its panel; closing it gives the focus back.
          await evaluate(`${board}.querySelector('[data-train-id="alpha#69"] button').click()`);
          await until(`!!document.querySelector('[data-panel="train"] bx-train-panel')`, 5000);
          await evaluate(`document.querySelector('[data-panel="train"] .bx-dock-bar > bx-icon-button button').click()`);
          await until(`document.activeElement?.closest('[data-train-id]')?.dataset.trainId === 'alpha#69'`, 5000);
          // The phone (river-phone.png): one repository at a time by tabs; trains, lander, now line, queue tabs.
          await size(390, 844);
          await until(`${board}?.dataset.phone === ''`, 15000);
          await new Promise((done) => setTimeout(done, 500));
          const phone = await evaluate(`(() => {
            const top = (e) => e.getBoundingClientRect().top;
            const river = document.querySelector('[data-testid="wg-river"] bx-river');
            return {
              repos: [...${board}.querySelectorAll('.bx-lb-repo')].map((r) => r.dataset.repo),
              tabs: [...${board}.querySelectorAll('[role="tab"]')].map((t) => t.textContent.trim()),
              tabRows: new Set([...${board}.querySelectorAll('[role="tab"]')].map((t) => Math.round(top(t)))).size,
              from: ${board}.querySelector('.bx-lb-from').textContent.replace(/\\s+/g, ' ').trim(),
              tops: [
                ${board}.querySelector('[role="tablist"]'),
                ${board}.querySelector('[data-row="trains"]'),
                ${board}.querySelector('[data-row="landers"]'),
                river.querySelector('.bx-rv-now'),
                river.querySelector('.bx-rv-queue-tabs'),
              ].map(top),
            };
          })()`);
          assert.deepEqual(phone.repos, ['alpha']);
          assert.deepEqual(await evaluate(meters), alpha, 'the job meters at 390 px');
          assert.deepEqual(
            phone.tabs.map((/** @type {string} */ t) => t.replace(/ ✗.*/, '')),
            [`${REPOS[0].emoji} NERV`, '🧱 Bricks', '🦺 Harness'],
          );
          assert.equal(phone.tabRows, 1, 'the tabs on one row');
          assert.equal(phone.from, `↑ ${language === 'it' ? 'da' : 'from'} Q-01, Q-02, Q-03, Q-04`);
          assert.deepEqual(
            phone.tops,
            [...phone.tops].sort((a, b) => a - b),
          );
          assert.equal(await evaluate(`!!document.querySelector('[data-zone="landing"]')`), false, 'no Landing zone');
          await shot('390');
          assert.equal(
            await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),
            true,
            'no sideways scroll',
          );
          if (!SHOTS) await axe('at 390');
        });
      } finally {
        fixture.close();
      }
    },
  );
}

// Found with real data: opened on a phone, the River kept the height measured before its tabs moved, and ended far above
// the window's end.
test('the River opened on a phone reaches the end of the window', { timeout: 180000 }, async () => {
  const fixture = await riverMock({
    language: 'en',
    clock: CLOCK,
    prs: PRS,
    landers: LANDERS,
    trains: TRAINS,
    repos: REPOS,
  });
  try {
    await browser(async (b) => {
      await b.page('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await fixture.open(b);
      await b.until(`!!document.querySelector('[data-testid="rv-board"] .bx-lb-train')`, 15000);
      await new Promise((done) => setTimeout(done, 500));
      const end = await b.evaluate(
        `document.querySelector('[data-testid="wg-river"] .bx-rv-scroll').getBoundingClientRect().bottom`,
      );
      assert.ok(end > 844 - 60 && end <= 844, `the River ends at ${end} of 844 px`);
    });
  } finally {
    fixture.close();
  }
});
