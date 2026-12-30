// @ts-check
// F-261 (owner 2026-12-22 and 2026-12-29, "the right col jumping dimensions when opening diff things"): the River's right
// column is one 🧱 Bricks bx-dock, 320 px whatever it shows (docs/design/river-v2/panels-default-1440.png,
// panels-open-1440.png). T01: Run, Calendar, Planned and Unplanned are its panels; they fold, move, float and come
// back, also by keyboard, and stay as they were left. T02: a batch, a step, a landing and a slot open as a panel on top of
// them and close again while neither the column, the River's queues nor the page moves by a pixel. On a phone there is no
// dock: the plan, a batch and a step are full screen. Italian and English; axe. In Chrome (run `npm run build` first). Neutral
// invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();
const RIVER = `document.querySelector('[data-testid="wg-river"]')`;
const DOCK = `${RIVER}.querySelector('bx-dock')`;
const panel = (/** @type {string} */ id) => `${DOCK}?.querySelector('[data-panel="${id}"]')`;
const PLAN = ['run', 'calendar', 'planned', 'unplanned'];
const ORDER = `[...(${DOCK}?.querySelectorAll('[data-panel]') ?? [])].map((p) => p.dataset.panel)`;
const title = (/** @type {string} */ id) => `${panel(id)}.querySelector('.bx-dock-title')`;
const shut = (/** @type {string} */ id) => `${panel(id)}.querySelector('.bx-dock-bar > bx-icon-button button')`;
const SAID = `${DOCK}.querySelector('.bx-dock-said').textContent.trim()`;

const WORDS = {
  en: {
    names: ['Run', 'Calendar', 'Planned', 'Unplanned'],
    opened: { batch: 'Batch', step: 'Step', train: 'Landing' },
    arrange: 'Arrange Planned',
    moved: 'Planned moved to position 4 of 4.',
    floated: 'Planned floats over the page.',
    float: 'Float over the page',
    back: 'Put back in the column',
  },
  it: {
    names: ['Esecuzione', 'Calendario', 'Pianificati', 'Da pianificare'],
    opened: { batch: 'Lotto', step: 'Passo', train: 'Arrivo' },
    arrange: 'Disponi Pianificati',
    moved: 'Pianificati: ora in posizione 4 di 4.',
    floated: 'Pianificati: ora sopra la pagina.',
    float: 'Porta sopra la pagina',
    back: 'Rimetti nella colonna',
  },
};

/** Where everything beside and in the column is, to the pixel's fraction: the River, its queues, the column, the scrolls. */
const PLACES = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width]; };
  const river = ${RIVER}.querySelector('bx-river'), all = ${RIVER}.getBoundingClientRect();
  const view = ${RIVER}.closest('.wg-view');
  return {
    river: box(river),
    queues: [...river.querySelectorAll('.bx-rv-head')].map(box),
    column: all.right - river.getBoundingClientRect().right,
    scrolls: [scrollX, scrollY, view.scrollTop, river.querySelector('.bx-rv-scroll').scrollTop],
  };
})()`;

const mock = (/** @type {'en' | 'it'} */ language) =>
  riverMock({
    language,
    clock: CLOCK,
    later: false,
    batches: [21, 31].map((from) => Array.from({ length: 9 }, (_, i) => `alpha:F-001-T${from + i}`)),
    repos: [
      { id: 'alpha', emoji: '🅰', label: 'Alpha' },
      { id: 'beta', emoji: '🅱', label: 'Beta' },
    ],
  });

/**
 * What an opened panel of the dock draws twice: the dock's bar has its title, frame and Close, so its body has no
 * heading or label that says the bar's words again, no other Close, no region of its own and no framed part round it all.
 */
const TWICE = (/** @type {string} */ id) => `(() => {
  const panel = ${panel(id)}, body = panel.querySelector('.bx-dock-body');
  const words = (e) => e.textContent.replace(/\\s+/g, ' ').trim().toLowerCase();
  const seen = (e) => e.checkVisibility();
  const bar = ['.bx-dock-heading', '.bx-dock-summary'].map((c) => words(panel.querySelector(c))).filter(Boolean);
  const said = new Set([...bar, ...bar.map((w) => w.replace(/^[^\\p{L}\\p{N}]+/u, ''))]);
  const close = /^(close|chiudi)\\b|^×$/i;
  const wide = body.querySelector('.bx-dock-content').clientWidth * 0.85;
  const high = body.querySelector('.bx-dock-content').clientHeight * 0.8;
  return {
    titles: [...body.querySelectorAll('h1, h2, h3, h4, p, strong, button')].filter((e) => seen(e) && said.has(words(e))).map(words),
    closes: [...panel.querySelectorAll('button')].filter((e) => seen(e) && close.test(e.getAttribute('aria-label') ?? words(e))).length,
    regions: body.querySelectorAll(':is(section, [role="region"])[aria-labelledby*="-panel-"]').length,
    frames: [...body.querySelectorAll('*')].filter((e) => {
      const r = e.getBoundingClientRect(), c = getComputedStyle(e);
      return r.width > wide && r.height > high && ['Top', 'Right', 'Bottom', 'Left'].every((s) => parseFloat(c['border' + s + 'Width']) > 0);
    }).map((e) => e.className),
  };
})()`;
const ONCE = { titles: [], closes: 1, regions: 0, frames: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  const w = WORDS[language];
  test(`the River's right column is one dock of the plan's panels (${language})`, { timeout: 180000 }, async () => {
    const fixture = await mock(language);
    try {
      await browser(async (b) => {
        const { evaluate, until, page, errors } = b;
        await fixture.open(b);
        await until(`${ORDER}.length === 4`, 10000);
        assert.deepEqual(await evaluate(ORDER), PLAN);
        assert.deepEqual(
          await evaluate(`[...${DOCK}.querySelectorAll('.bx-dock-heading')].map((h) => h.textContent.trim())`),
          w.names,
        );
        assert.equal(await evaluate(`${DOCK}.querySelector('.bx-dock').getBoundingClientRect().width`), 320);
        const open = `Object.fromEntries([...${DOCK}.querySelectorAll('[data-panel]')].map((p) => [p.dataset.panel, p.querySelector('.bx-dock-title').getAttribute('aria-expanded') === 'true']))`;
        assert.deepEqual(await evaluate(open), { run: false, calendar: true, planned: true, unplanned: true });
        // Run folded says its line; no panel's title is drawn twice.
        assert.match(await evaluate(`${title('run')}.textContent`), /\d/);
        assert.equal(await evaluate(`${DOCK}.querySelectorAll('bx-card').length`), 0, 'no card in a panel');
        // The column ends with the River, no panel past it, and Planned is the one with the free height.
        const high = await evaluate(`(() => {
          const at = (e) => e.getBoundingClientRect(), panels = [...${DOCK}.querySelectorAll('[data-panel]')];
          return { gap: at(${DOCK}).bottom - at(panels.at(-1)).bottom, river: at(${RIVER}.querySelector('bx-river')).bottom - at(${DOCK}).bottom, planned: at(${panel('planned')}).height };
        })()`);
        assert.ok(Math.abs(high.gap) <= 1 && Math.abs(high.river) <= 1, JSON.stringify(high));
        assert.ok(high.planned >= 200, JSON.stringify(high));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('bx-dock')), { violations: [], undecided: [] });

        // By keyboard: a title's arrow moves its panel, and it is said.
        await evaluate(`${title('planned')}.focus()`);
        await page('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'ArrowDown',
          code: 'ArrowDown',
          windowsVirtualKeyCode: 40,
        });
        await until(`${SAID} === ${JSON.stringify(w.moved)}`, 5000);
        assert.deepEqual(await evaluate(ORDER), ['run', 'calendar', 'unplanned', 'planned']);
        // The grip's menu floats it over the page and puts it back; the River stays where it is.
        const grip = `${panel('planned')}.querySelector('.bx-dock-grip')`;
        assert.equal(await evaluate(`${grip}.getAttribute('aria-label')`), w.arrange);
        const item = (/** @type {string} */ words) =>
          `[...${DOCK}.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === ${JSON.stringify(words)})`;
        const before = await evaluate(PLACES);
        await evaluate(`${grip}.click()`);
        await until(`!!${item(w.float)}`, 5000);
        await evaluate(`${item(w.float)}.click()`);
        await until(`${SAID} === ${JSON.stringify(w.floated)}`, 5000);
        assert.deepEqual(await evaluate(PLACES), before, 'a floating panel moves nothing');
        assert.equal(
          await evaluate(
            `(() => { const r = ${panel('planned')}.getBoundingClientRect(); return ${panel('planned')}.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`,
          ),
          true,
          'it lies over the River',
        );
        await evaluate(`${grip}.click()`);
        await until(`!!${item(w.back)}`, 5000);
        await evaluate(`${item(w.back)}.click()`);
        await until(`!${DOCK}.querySelector('.bx-dock-floating')`, 5000);
        await evaluate(`${title('calendar')}.click()`);
        await until(`${title('calendar')}.getAttribute('aria-expanded') === 'false'`, 5000);

        // Kept on this device; what cannot be read is as at first.
        await fixture.open(b);
        await until(`${ORDER}.length === 4`, 10000);
        assert.deepEqual(await evaluate(ORDER), ['run', 'calendar', 'unplanned', 'planned']);
        assert.equal(await evaluate(`${title('calendar')}.getAttribute('aria-expanded')`), 'false');
        await evaluate(`localStorage.setItem('nerv.river.dock', '{"order":7,')`);
        await fixture.open(b);
        await until(`${ORDER}.length === 4`, 10000);
        assert.deepEqual(await evaluate(ORDER), PLAN);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });

  test(`opening things beside the River moves nothing (${language})`, { timeout: 180000 }, async () => {
    const fixture = await mock(language);
    try {
      await browser(async (b) => {
        const { evaluate, until, page, errors } = b;
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await fixture.open(b);
        await stackAll(b);
        await until(
          `!!${RIVER}.querySelector('[data-train-id="alpha#78"] button') && !!${RIVER}.querySelector('bx-calendar')`,
          15000,
        );
        await new Promise((done) => setTimeout(done, 700));
        const still = await evaluate(PLACES);
        assert.equal(still.queues.length, 4);
        const same = async (/** @type {string} */ when) => {
          await new Promise((done) => setTimeout(done, 500));
          assert.deepEqual(await evaluate(PLACES), still, when);
        };
        const press = (/** @type {string} */ at) =>
          evaluate(`(() => { const e = ${at}; e.focus({ preventScroll: true }); e.click(); })()`);
        const band = `${RIVER}.querySelector('[data-batch-id="q1-b1"] button.bx-bb')`;
        // The first card in view: those of the done steps are folded away.
        const card = `[...${RIVER}.querySelectorAll('[data-batch-id="q1-b1"] bx-step-card button')].find((e) => e.checkVisibility())`;
        const train = `${RIVER}.querySelector('[data-testid="rv-board"] [data-train-id="alpha#78"] button')`;
        const slot = `${RIVER}.querySelector('[data-testid="rv-plan-planned"] [data-testid="rv-slot"] button')`;

        /** @type {Record<string, object>} */
        const drawn = {};
        for (const [id, opener, shows] of /** @type {const} */ ([
          ['step', card, 'wg-detail'],
          ['batch', band, 'rv-panel'],
          ['train', train, 'rv-train-panel'],
          ['slot', slot, 'group-panel'],
        ])) {
          await press(opener);
          await until(
            `!!${RIVER}.querySelector('[data-testid="${shows}"]') || !!document.querySelector('[data-testid="${shows}"]')`,
            10000,
          );
          await same(`${id} opened`);
          assert.deepEqual(await evaluate(ORDER), [id, ...PLAN], `${id}: on top, the plan's panels stay`);
          assert.equal(await evaluate(`${panel(id)}.contains(document.activeElement)`), true, `${id}: takes the focus`);
          if (id !== 'slot')
            assert.equal(await evaluate(`${panel(id)}.querySelector('.bx-dock-heading').textContent`), w.opened[id]);
          drawn[id] = await evaluate(TWICE(id));
          await press(shut(id));
          await until(`!${panel(id)}`, 5000);
          await same(`${id} closed`);
          assert.equal(await evaluate(`document.activeElement === ${opener}`), true, `${id}: the focus is back`);
        }
        assert.deepEqual(
          drawn,
          { step: ONCE, batch: ONCE, train: ONCE, slot: ONCE },
          'one title, one frame, one Close',
        );

        // A batch, then one of its steps from its panel: both stay, as drawn; Escape closes the step, then the batch.
        await press(band);
        await until(`!!${panel('batch')}?.querySelector('bx-step-card button')`, 5000);
        await press(`${panel('batch')}.querySelector('bx-step-card button')`);
        await until(`!!${panel('step')}?.querySelector('[data-testid="wg-detail"]')`, 10000);
        assert.deepEqual(await evaluate(ORDER), ['step', 'batch', ...PLAN]);
        await same('a batch and its step opened');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('bx-dock')), { violations: [], undecided: [] });
        const escape = () =>
          page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await escape();
        await until(`!${panel('step')}`, 5000);
        assert.deepEqual(await evaluate(ORDER), ['batch', ...PLAN], 'one Escape, one panel');
        await escape();
        await until(`!${panel('batch')}`, 5000);
        await same('both closed');
        // Another batch takes the open one's panel (the page stopped answering here while this was built).
        await press(band);
        await until(`${panel('batch')}?.innerText.includes('Q-01·1')`, 5000);
        await press(`${RIVER}.querySelector('[data-batch-id="q2-b1"] button.bx-bb')`);
        await until(`${panel('batch')}?.innerText.includes('Q-02·1')`, 5000);
        assert.deepEqual(await evaluate(ORDER), ['batch', ...PLAN], 'one batch at a time');
        await same('another batch opened');
        await press(shut('batch'));
        await until(`!${panel('batch')}`, 5000);
        // What opened it is half scrolled out of view: closing gives it the focus and still scrolls nothing (on Linux's
        // fonts the train is, by 18 px, as the River opens).
        for (const [id, opener] of /** @type {const} */ ([
          ['train', train],
          ['batch', band],
          ['step', card],
        ])) {
          await evaluate(`(() => {
            const area = ${RIVER}.querySelector('.bx-rv-scroll'), e = ${opener}.getBoundingClientRect();
            area.scrollTop += e.top + e.height / 2 - area.getBoundingClientRect().top;
          })()`);
          await new Promise((done) => setTimeout(done, 300));
          const cut = await evaluate(PLACES);
          await press(opener);
          await until(`!!${panel(id)}`, 10000);
          await press(shut(id));
          await until(`!${panel(id)}`, 5000);
          await new Promise((done) => setTimeout(done, 500));
          assert.deepEqual(await evaluate(PLACES), cut, `${id}, half out of view: opened and closed`);
        }
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });

  test(
    `on a phone the plan, a batch and a step are full screen, with no dock (${language})`,
    { timeout: 180000 },
    async () => {
      const fixture = await mock(language);
      try {
        await browser(async (b) => {
          const { evaluate, until, page, errors } = b;
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await fixture.open(b);
          const full = async (/** @type {string} */ at) => {
            await until(`!!${at}`, 10000);
            assert.deepEqual(
              await evaluate(
                `(() => { const r = ${at}.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); })()`,
              ),
              [0, 0, 390, 844],
            );
            assert.equal(await evaluate(`document.querySelectorAll('bx-dock').length`), 0);
          };
          // With no dock over it, a sheet's own head has its title and Close, each once.
          const once = async (/** @type {string} */ shows, /** @type {RegExp} */ title) => {
            const sheet = `document.querySelector('[data-testid="${shows}"]').closest('dialog')`;
            const seen = await evaluate(`({
              titles: [...${sheet}.querySelectorAll('h1, h2, h3, strong')].filter((e) => e.checkVisibility()).map((e) => e.textContent.trim()),
              closes: [...${sheet}.querySelectorAll('button')].filter((e) => e.checkVisibility() && /^(close|chiudi)/i.test(e.getAttribute('aria-label') ?? e.textContent.trim())).length,
            })`);
            assert.equal(seen.closes, 1, `${shows}: one Close`);
            assert.equal(
              seen.titles.filter((/** @type {string} */ t) => title.test(t)).length,
              1,
              JSON.stringify(seen),
            );
          };
          await evaluate(`document.querySelector('[data-testid="rv-plan-open"]').click()`);
          await full(`document.querySelector('[data-testid="rv-plan"]')`);
          await evaluate(`document.querySelector('[data-testid="rv-plan-close"]').click()`);
          await stackAll(b);
          await evaluate(`${RIVER}.querySelector('[data-batch-id="q1-b1"] button.bx-bb').click()`);
          await full(`document.querySelector('[data-testid="rv-panel"]')?.closest('dialog')`);
          await once('rv-panel', /^Q-01·1$/);
          await evaluate(
            `document.querySelector('[data-testid="rv-panel"] .bx-gp-head bx-icon-button button').click()`,
          );
          await until(`!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          await evaluate(`${RIVER}.querySelector('[data-batch-id="q1-b1"] bx-step-card button').click()`);
          await full(`document.querySelector('[data-testid="wg-detail"]')?.closest('dialog')`);
          await once('wg-detail', /^alpha:F-001-T\d\d$/);
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        fixture.close();
      }
    },
  );
}
