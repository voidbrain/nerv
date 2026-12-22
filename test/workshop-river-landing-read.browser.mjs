// @ts-check
// F-238-T04 (review of #2392): a landing read that fails, answers HTTP 500 or comes late never looks like "nothing is
// landing". On a refresh the last good landers and trains stay, one line says so and nothing moves; at opening the line
// says the landers were not read. The plan column leaves the River its four queues at 1440 px. In Chrome (run
// `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
/** In the page: `refresh()` runs the River's 30 s timer. */
const REFRESH = `(() => {
  const timer = setInterval, every = [];
  window.refresh = () => every.forEach((f) => f());
  window.setInterval = (f, ms, ...a) => { if (ms === 30000) every.push(f); return timer(f, ms, ...a); };
})();`;
const WORDS = {
  en: { unread: 'Landers not read', kept: /^Landers not read, last read \d\d:\d\d$/ },
  it: { unread: 'Lander non letti', kept: /^Lander non letti, ultima lettura \d\d:\d\d$/ },
};
const river = `document.querySelector('[data-testid="wg-river"]')`;
const line = `document.querySelector('[data-testid="rv-unread"]').textContent.trim()`;
const drawn = `[${river}.querySelectorAll('[data-lander-id]').length, ${river}.querySelectorAll('.bx-lb-train').length]`;
const places = `['.bx-rv-now', '.bx-lb-train', '.bx-rv-scroll'].map((s) => Math.round(${river}.querySelector(s).getBoundingClientRect().top))`;
const settle = () => new Promise((done) => setTimeout(done, 700));
const failed = () => ({ state: 'failed', reason: 'gh failed for alpha: offline' });
const broken = () => {
  throw new Error('gh failed: offline');
};

for (const language of /** @type {const} */ (['en', 'it']))
  test(`a failed landing read keeps the last landers and says so (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    let answer = () => /** @type {object | null} */ (null);
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      landers: [{ repo: 'alpha', prs: [31] }],
      landingRead: () => answer(),
    });
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await page('Page.addScriptToEvaluateOnNewDocument', { source: REFRESH });
        await evaluate('1');
        for (const [width, height] of [
          [1440, 1036],
          [390, 844],
        ]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          answer = () => null;
          await fixture.open(b);
          await until(`!!${river}.querySelector('.bx-lb-train')`, 10000);
          await settle();
          assert.equal(await evaluate(line), '', 'a good read says nothing');
          const before = [await evaluate(drawn), await evaluate(places)];
          for (const bad of [failed, broken]) {
            answer = bad;
            await evaluate('refresh()');
            await until(`${line} !== ''`, 10000);
            await settle();
            assert.match(await evaluate(line), w.kept);
            assert.deepEqual([await evaluate(drawn), await evaluate(places)], before, `at ${width}: nothing moves`);
            answer = () => null;
            await evaluate('refresh()');
            await until(`${line} === ''`, 10000);
          }
          // A search answer has its own line: the two never print on each other, and the second to come moves nothing.
          await evaluate(
            `(() => { const i = document.querySelector('[data-testid="rv-search"]'); i.value = 'F-001-T14'; i.dispatchEvent(new Event('input')); i.form.requestSubmit(); })()`,
          );
          const said = (/** @type {string} */ id) =>
            `(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('[data-testid="${id}"]')); const b = r.getBoundingClientRect(); return [b.top, b.bottom]; })()`;
          await until(`/T14/.test(document.querySelector('[data-testid="rv-found"]').textContent)`, 5000);
          await settle();
          const answered = await evaluate(places);
          answer = failed;
          await evaluate('refresh()');
          await until(`${line} !== ''`, 10000);
          await settle();
          const [unread, found] = [await evaluate(said('rv-unread')), await evaluate(said('rv-found'))];
          assert.ok(unread[1] <= found[0] || found[1] <= unread[0], `at ${width}: ${JSON.stringify([unread, found])}`);
          assert.deepEqual(await evaluate(places), answered, `at ${width}: nothing moves under a search answer`);
          // At opening there is nothing to keep: the River says the landers were not read.
          answer = failed;
          await fixture.open(b);
          await until(`${line} === ${JSON.stringify(w.unread)}`, 10000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="rv-unread"]')), { violations: [], undecided: [] });
          // A read slower than the River's wait: the line until it answers.
          let go = () => {};
          const held = new Promise((done) => (go = () => done(null)));
          answer = () => held;
          await fixture.open(b);
          assert.equal(await evaluate(line), w.unread);
          go();
          await until(`${line} === '' && !!${river}.querySelector('.bx-lb-train')`, 10000);
        }
      });
    } finally {
      fixture.close();
    }
  });

test(
  "the fourth queue and the past's button fit at 1440 px, and the week keeps to its days",
  { timeout: 180000 },
  async () => {
    const beta = (/** @type {number} */ n) => `beta:F-002-T0${n}`;
    for (const language of /** @type {const} */ (['en', 'it'])) {
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        repos: [
          { id: 'alpha', emoji: '📡', label: 'Alpha' },
          { id: 'beta', emoji: '🧱', label: 'Beta' },
        ],
        later: false,
        batches: [
          [beta(1), beta(2)],
          [beta(3), beta(4)],
        ],
        // A failed train whose PR the last batch fixes: its line back widens the gaps between the queues.
        trains: (at) => [
          {
            repo: 'beta',
            number: 12,
            members: [17],
            checks: 'failed',
            failed: [{ name: 'browser 3', url: '' }],
            landed: false,
            mergedAt: null,
            startedAt: at(12),
            prs: [{ number: 17, title: 'Invented 17', checks: 'failed', merged: false }],
          },
        ],
        setup: (store) => store.queues().progress(4, beta(3), { state: 'open', pr: 17 }),
      });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1036,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await fixture.open(b);
          await until(
            `${river}.querySelectorAll('.bx-rv-head').length === 4 && !!document.querySelector('nerv-plan-column .bx-cal-chip') && !!${river}.querySelector('.bx-rv-return')`,
            15000,
          );
          await settle();
          assert.equal(
            await evaluate(
              `(() => { const s = ${river}.querySelector('.bx-rv-scroll'); return s.scrollWidth - s.clientWidth; })()`,
            ),
            0,
            'no sideways scroll',
          );
          const days = await evaluate(
            `[...document.querySelectorAll('nerv-plan-column .bx-cal-day')].map((d) => { const r = d.getBoundingClientRect(); return [r.left, r.right, ...[...d.querySelectorAll('.bx-cal-chip')].map((c) => c.getBoundingClientRect().right)]; })`,
          );
          assert.equal(days.length, 7);
          for (const [n, [, ...rights]] of days.slice(0, -1).entries())
            assert.ok(
              Math.max(...rights) <= days[n + 1][0] + 0.5,
              `day ${n + 1} runs into the next: ${JSON.stringify(days)}`,
            );
        });
      } finally {
        fixture.close();
      }
    }
  },
);
