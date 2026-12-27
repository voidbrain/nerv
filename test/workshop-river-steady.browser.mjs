// @ts-check
// B-535-T01: nothing that arrives above the now line moves it. Each of the River's reads is held in turn until the rest
// is drawn, then let go; then a refresh brings a new landed train and one more waiting PR. The now line stays within
// 1 px at every painted frame, at 1440 and 390 px, with the whole past drawn above it. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { GATE, riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const READS = ['live-index/queue-batches', 'landing-zone', 'live-index/step-landings', 'queues/health'];

const member = (/** @type {number} */ number, /** @type {string} */ checks, merged = false) => ({
  number,
  title: `Invented ${number}`,
  checks,
  merged,
});
const landed = (/** @type {number} */ number, /** @type {string} */ mergedAt) => ({
  repo: 'alpha',
  number,
  members: [number - 1],
  checks: 'passed',
  failed: [],
  landed: true,
  mergedAt,
  startedAt: mergedAt,
  prs: [member(number - 1, 'passed', true)],
});
const waits = (/** @type {number} */ number) => ({
  repo: 'alpha',
  number,
  status: 'pending',
  checks: { passed: 9, total: 14 },
  failed: [],
  mergedAt: null,
  train: null,
});

test('the now line stays put while each read arrives and on a refresh', { timeout: 300000 }, async () => {
  let later = false;
  const landers = [{ repo: 'alpha', prs: [31, 32] }];
  const prs = [waits(31), waits(32)];
  const fixture = await riverMock({
    language: 'en',
    clock: CLOCK,
    prs,
    landers,
    past: (now) => [
      {
        queue: 1,
        batch: 0,
        frozen: new Date(now - 9 * 3600_000).toISOString(),
        ended: new Date(now - 5 * 3600_000).toISOString(),
        steps: [{ step: 'alpha:F-001-T90', state: 'done', pr: 60, note: null, updated: null }],
      },
    ],
    trains: (at) => [
      ...(later ? [landed(75, at(1))] : []),
      landed(71, at(170)),
      landed(65, at(300)),
      {
        ...landed(78, at(0)),
        landed: false,
        mergedAt: null,
        startedAt: at(20),
        checks: 'running',
        prs: [member(76, 'running'), member(77, 'waiting')],
        members: [76, 77],
      },
    ],
  });
  try {
    await browser(async (b) => {
      const { evaluate, until, page } = b;
      await page('Page.addScriptToEvaluateOnNewDocument', { source: GATE });
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      const watch = () => evaluate('watchNow()');
      /** The most the now line moved, at any painted frame, from where it was. */
      const most = () =>
        evaluate(
          `(() => { const t = stopNow(); return Math.round(Math.max(...t.map((y) => Math.abs(y - t[0])))); })()`,
        );
      const settle = () => new Promise((done) => setTimeout(done, 900));
      const moved = {};
      const rows = [];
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
        for (const read of READS) {
          await fixture.open(b, read);
          await settle();
          await watch();
          await evaluate('letGo()');
          await until(`!!${river}.querySelector('.bx-lb-train')`, 15000);
          await settle();
          moved[`${width} ${read}`] = await most();
        }
        rows.push(await evaluate(`${river}.querySelectorAll('.bx-rv-past-row').length`));
        await watch();
        later = true;
        landers[0].prs = [31, 32, 33];
        prs.push(waits(33));
        await evaluate('refresh()');
        await until(`${river}.querySelectorAll('[data-row="landers"] li').length === 3`, 15000);
        await settle();
        moved[`${width} refresh`] = await most();
        later = false;
        landers[0].prs = [31, 32];
        prs.pop();
      }
      assert.deepEqual(
        Object.entries(moved).filter(([, px]) => px > 1),
        [],
      );
      assert.deepEqual(rows, [2, 2], 'every landed train is drawn');
    });
  } finally {
    fixture.close();
  }
});

// F-238-T04 (owner 2026-12-22): on opening the River waits for its first landing read, at most a second, so the trains
// and landers are in view from the start; a slower read never moves the page.
test(
  'the River opens with its landers in view, and without them when the read is slow',
  { timeout: 180000 },
  async () => {
    const fixture = await riverMock({
      language: 'en',
      clock: CLOCK,
      landers: [{ repo: 'alpha', prs: [31] }],
      prs: [waits(31)],
    });
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        await page('Page.addScriptToEvaluateOnNewDocument', { source: GATE });
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1036,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const river = `document.querySelector('[data-testid="wg-river"]')`;
        const top = (/** @type {string} */ sel) =>
          evaluate(`${river}.querySelector('${sel}').getBoundingClientRect().top`);
        await fixture.open(b, 'step-landings');
        await until(`!!${river}.querySelector('.bx-lb-train')`, 10000);
        await new Promise((done) => setTimeout(done, 700));
        assert.ok((await top('.bx-lb-train')) >= (await top('.bx-rv-scroll')), 'the train is in view');
        // `open` waits for the batches: they are drawn while the landing read is still held.
        await fixture.open(b, 'landing-zone');
        assert.equal(await evaluate(`!!${river}.querySelector('.bx-lb-train')`), false);
        assert.equal(await evaluate(`!!${river}.querySelector('[data-testid="rv-reading"]')`), false);
        // The Agenda's train line asks for the landing board: a read that comes late scrolls to it, but never once the
        // reader has pressed a key or scrolled.
        await page('Page.addScriptToEvaluateOnNewDocument', {
          source: `(() => { const go = Element.prototype.scrollIntoView; window.jumps = 0; Element.prototype.scrollIntoView = function (o) { if (this.dataset?.testid === 'rv-board') window.jumps++; return go.call(this, o); }; })();`,
        });
        const origin = await evaluate('location.origin');
        const jumps = [];
        for (const pressed of [false, true]) {
          await page('Page.navigate', { url: origin + '/workshop?river=landing' });
          await until(`!!${river}?.querySelector('bx-batch-band')`, 15000);
          if (pressed) await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))`);
          await evaluate('letGo()');
          await until(`!!${river}.querySelector('.bx-lb-train')`, 10000);
          await new Promise((done) => setTimeout(done, 500));
          jumps.push(await evaluate('jumps'));
        }
        assert.deepEqual(jumps, [1, 0]);
      });
    } finally {
      fixture.close();
    }
  },
);

// B-535-T01 (review of #2573): the reader scrolls at the very moment the past arrives, late on a drawn page and again on
// a refresh. The river goes as far as the wheel says and never further, at any painted frame. Chrome here; WebKit, which
// threw the reader up, has its own tests in 🧱 Bricks (B-096-T03, e2e/river-past-scroll.spec.ts).
test('the River goes as far as the wheel while the past arrives', { timeout: 180000 }, async () => {
  const STEP = 25;
  let count = 120;
  const fixture = await riverMock({
    language: 'en',
    clock: CLOCK,
    trains: (at) => Array.from({ length: count }, (_, i) => landed(101 + i, at((count - i) * 60))),
  });
  try {
    await browser(async (b) => {
      const { evaluate, until, page } = b;
      await page('Page.addScriptToEvaluateOnNewDocument', { source: GATE });
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      const rows = `${river}.querySelectorAll('.bx-rv-past-row').length`;
      const settle = () => new Promise((done) => setTimeout(done, 900));
      const wrong = [];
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
        for (const steps of [1, 4]) {
          count = 120;
          await fixture.open(b, 'landing-zone');
          // Later than the River waits for its first landing read: the past comes on a drawn page.
          await new Promise((done) => setTimeout(done, 1500));
          assert.equal(await evaluate(rows), 0);
          for (const [arrival, start, now] of [
            ['first load', 'letGo()', 120],
            ['refresh', 'refresh()', 121],
          ]) {
            count = Number(now);
            const [x, y] = await evaluate(
              `(() => { const r = ${river}.querySelector('.bx-rv-scroll').getBoundingClientRect(); return [r.left + r.width / 2, (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2]; })()`,
            );
            const room = `(() => { const s = ${river}.querySelector('.bx-rv-scroll'); return s.scrollHeight - s.clientHeight - s.scrollTop; })()`;
            assert.ok((await evaluate(room)) >= steps * STEP, 'the River has room to scroll as far');
            const wheel = () => page('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: STEP });
            await evaluate('watchNow()');
            const arrives = evaluate(String(start));
            for (let i = 0; i < steps; i++) await wheel();
            await arrives;
            await until(`${rows} === ${now}`, 15000);
            await settle();
            const tops = await evaluate('stopNow()');
            const far = steps * STEP;
            const up = Math.max(...tops) - tops[0];
            const down = tops[0] - Math.min(...tops);
            const end = tops[0] - tops.at(-1);
            if (up > 1 || down > far + 1 || Math.abs(end - far) > 1)
              wrong.push({ width, steps, arrival, up, down, end });
          }
        }
      }
      assert.deepEqual(wrong, []);
    });
  } finally {
    fixture.close();
  }
});
