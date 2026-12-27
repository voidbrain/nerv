// @ts-check
// F-238-T13 (review of #2494): in a narrow gap a line can find no room; the card that waits says
// so; with the switch off and on a phone it says nothing. Italian and English. In Chrome (run `npm run build` first).
// A wait that follows from another batch has no line either: with the switch on its card says through which batch.
// Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { riverMock } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const id = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;

for (const [language, noRoom, waits, through] of /** @type {const} */ ([
  ['en', 'no room for a line', 'waits on', 'through'],
  ['it', 'linea senza spazio', 'aspetta', 'tramite'],
]))
  test(`a dependency whose line has no room says so on its card (${language})`, { timeout: 180000 }, async () => {
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      later: false,
      batches: [21, 31].map((from) => Array.from({ length: 10 }, (_, i) => id(from + i))),
      // Each step after the first four batches needs three or four earlier ones, across the queues.
      dependsOn: Object.fromEntries(
        Array.from({ length: 50 }, (_, i) => 51 + i).map((n) => [
          id(n),
          (n % 2 ? [10, 21, 32, 43] : [13, 26, 39]).flatMap((k) => (n - k > 10 ? [id(n - k)] : [])),
        ]),
      ),
    });
    try {
      await browser(async (b) => {
        const { evaluate, until, page } = b;
        const size = (/** @type {number} */ width) =>
          page('Emulation.setDeviceMetricsOverride', {
            width,
            height: 1400,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
        await size(1440);
        await fixture.open(b);
        await until(`${RIVER}.querySelectorAll('[data-batch-id]').length > 4`, 15000);
        const told = `[...${RIVER}.querySelectorAll('.bx-bb-return')].map((p) => p.textContent.trim()).filter((s) => s.includes(${JSON.stringify(noRoom)}))`;
        assert.deepEqual(await evaluate(told), [], 'the switch off: no words');
        /** The row of the card whose waits all follow from the batch before it. */
        const row = `${RIVER}.querySelector('[data-batch-id="q1-b4"] .bx-bb-note-text')`;
        const three = `${waits} Q-04·1, Q-02·1, Q-03·1`;
        assert.equal(await evaluate(`${row}.textContent.trim()`), three, 'the switch off: as before');
        // Bricks B-106-T06 and T08 find every line of this plan its place in the 46 px of a NERV gap; 26 px leaves some out.
        await evaluate(`document.head.append(Object.assign(document.createElement('style'), {
          textContent: '.bx-rv { --bx-river-gap-min: 26px !important; --bx-river-gap-needs: 26px !important; --bx-river-gap-lines: 26px !important; }' })) ?? true`);
        await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
        await until(`${RIVER}.querySelectorAll('.bx-rv-need').length > 0`, 15000);
        await new Promise((done) => setTimeout(done, 1500));
        /** Each batch waited for with no line that says it, and whether its card tells. */
        const missing = await evaluate(`(() => {
          const lines = [...${RIVER}.querySelectorAll('.bx-wg-line')].map((l) => [l.dataset.line, l.getAttribute('aria-label')]);
          return [...${RIVER}.querySelectorAll('[data-batch-id]')].flatMap((c) => {
            const said = [...c.querySelectorAll('.bx-bb-return')].map((p) => p.textContent).filter((s) => s.includes(${JSON.stringify(noRoom)})).join();
            return [...(c.textContent.match(/(?:waits on|aspetta) (?:Q-\\d+·\\d+(?:, )?)+/)?.[0] ?? '').matchAll(/Q-(\\d+)·(\\d+)/g)]
              .filter(([on, q, n]) => !lines.some(([l, why]) => l.endsWith('->' + c.dataset.batchId) && (l.startsWith('q' + Number(q) + '-b' + n + '->') || why.includes(on))))
              .map(([on]) => ({ on, card: c.dataset.batchId, told: said.includes(on) }));
          });
        })()`);
        // No line of its own, and the card says why, whole on its two lines, in the widest font a reader may have.
        await evaluate(`document.head.append(Object.assign(document.createElement('style'), {
          textContent: '.bx-bb-note-text { font-family: Verdana, "DejaVu Sans", sans-serif !important; }' })) ?? true`);
        assert.equal(await evaluate(`${row}.textContent.trim()`), `${three} ${through} Q-01·3`);
        const seen = await evaluate(
          `(() => { const r = ${row}; return { cut: r.scrollHeight > r.clientHeight + 1 || r.scrollWidth > r.clientWidth + 1, lines: Math.round(r.clientHeight / parseFloat(getComputedStyle(r).lineHeight)) }; })()`,
        );
        assert.deepEqual(seen, { cut: false, lines: 2 });
        assert.ok(missing.length > 0, 'a plan with a line that has no room');
        assert.deepEqual(
          missing.filter((/** @type {{ told: boolean }} */ m) => !m.told),
          [],
          'each told on its card',
        );
        const cut = `[...${RIVER}.querySelectorAll('.bx-bb-return')].some((p) => p.textContent.includes(${JSON.stringify(noRoom)}) && p.scrollWidth > p.clientWidth + 1 && !p.title)`;
        assert.equal(await evaluate(cut), false, 'one cut short has its words whole on hover');
        // A phone draws no line across its queues, so no line is missing there.
        await size(390);
        await fixture.open(b);
        await until(`${RIVER}.querySelectorAll('[data-batch-id]').length > 0`, 15000);
        await new Promise((done) => setTimeout(done, 1500));
        assert.deepEqual(await evaluate(told), [], 'a phone: no words');
      });
    } finally {
      fixture.close();
    }
  });

for (const [language, waits, other] of /** @type {const} */ ([
  ['en', 'waits on', 'other'],
  ['it', 'aspetta', 'altr'],
]))
  test(
    `F-238-T14: a card that counts what it waits on names it all on hover, press, Enter and tap (${language})`,
    { timeout: 180000 },
    async () => {
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        later: false,
        // Seven queues (steps 60 and 61 have their own night); every later step needs one of each batch before it.
        batches: [21, 31, 41, 51, 71].map((from) => Array.from({ length: 9 }, (_, i) => id(from + i))),
        dependsOn: Object.fromEntries(
          Array.from({ length: 21 }, (_, i) => 80 + i).map((n) => [
            id(n),
            [11, 21, 31, 41, 51, 62, 71, 80, 90].filter((k) => k + 9 < n).map(id),
          ]),
        ),
      });
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1400,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await fixture.open(b);
          await until(`${RIVER}.querySelectorAll('[data-batch-id]').length > 7`, 15000);
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          const notes = `[...${RIVER}.querySelectorAll('.bx-bb-note')]`;
          const counted = `${notes}.filter((n) => /\\+ \\d+ ${other}/.test(n.querySelector('button').textContent))`;
          await until(`${counted}.length > 0`, 10000);
          const whole = await evaluate(`${counted}[0].title`);
          assert.ok(whole.startsWith(waits), whole);
          assert.doesNotMatch(whole, /\+ \d+/);
          for (const q of [2, 3, 4, 5, 6, 7]) assert.ok(whole.includes(`Q-0${q}·1`), whole);
          await evaluate(`${counted}[0].querySelector('button').click()`);
          await until(
            `${counted}[0].querySelector('bx-popover').textContent.trim() === ${JSON.stringify(whole)}`,
            5000,
          );
          // The same with a key and with a finger: Escape puts it away, Enter and a tap open it again.
          const open = `(() => { const p = ${counted}[0].querySelector('bx-popover'); return p.getClientRects().length > 0 && p.textContent.trim() === ${JSON.stringify(whole)}; })()`;
          const key = async (/** @type {string} */ name, /** @type {number} */ code, text = '') => {
            await page('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: name,
              code: name,
              windowsVirtualKeyCode: code,
              ...(text ? { text } : {}),
            });
            await page('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
          };
          await evaluate(`${counted}[0].querySelector('button').focus()`);
          await key('Escape', 27);
          await until(`!${open}`, 5000);
          await key('Enter', 13, '\r');
          await until(open, 5000);
          await key('Escape', 27);
          await until(`!${open}`, 5000);
          await page('Emulation.setTouchEmulationEnabled', { enabled: true });
          await evaluate(`${counted}[0].scrollIntoView({ block: 'center' })`);
          await new Promise((done) => setTimeout(done, 300));
          const at = await evaluate(
            `(() => { const r = ${counted}[0].querySelector('button').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 8 }; })()`,
          );
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await until(open, 5000);
        });
      } finally {
        fixture.close();
      }
    },
  );
