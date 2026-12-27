// @ts-check
// F-181-T38: the River's right column as the approved mock's four panels (docs/design/river-v2/mock2-1440.png): Run,
// the calendar, Planned and Unplanned, each a 🧱 Bricks bx-card. Run: "the same as the Timeline's Queues in parallel"
// in its head, no select (its row's ⋯ sets the agents), a later run "Start 1 agent at tomorrow 01:00 · Queue C". The
// calendar: no title, today picked on open and its slots listed under it. Planned: "N slots" in its head, each slot a
// card with its steps as chips, or "Drop steps here". Unplanned: "steps to place · N" in its head, its hint under the
// steps. On a phone (390 px) Plan opens the same four panels full screen. Italian and English; axe clean. In Chrome
// (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock } from './fixtures/river-mock.mjs';
import { runnerModels } from '../src/queue-runs.ts';

const CLOCK = pinClock();

const WORDS = {
  en: {
    heads: ['Run', '', 'Planned', 'Unplanned'],
    runMeta: "the same as the Timeline's Queues in parallel",
    later: /^Start 1 agent at (?:today|tomorrow) \d\d:\d\d · Q-03$/,
    calendar: 'Plan calendar',
    views: ['Week', 'Month'],
    today: 'Mon 7 Dec',
    picked: 'clicked day',
    slots: /^\d+ slots?$/,
    drop: 'Drop steps here',
    unplanned: /^steps to place · \d+$/,
    hint: /^Drag a step/,
    agents: '3 agents',
  },
  it: {
    heads: ['Esecuzione', '', 'Pianificati', 'Da pianificare'],
    runMeta: 'la stessa impostazione di Code in parallelo della Timeline',
    later: /^Avvia 1 agente alle (?:oggi|domani) \d\d:\d\d · Q-03$/,
    calendar: 'Calendario del piano',
    views: ['Settimana', 'Mese'],
    today: 'lun 7 dic',
    picked: 'giorno scelto',
    slots: /^\d+ slot$/,
    drop: 'Trascina qui i passi',
    unplanned: /^passi da collocare · \d+$/,
    hint: /^Trascina un passo/,
    agents: '3 agenti',
  },
};

/**
 * In the page: the empty bands of the plan column in px, top to bottom: the heights that no text, control, icon or day
 * cell reaches. What the sections' scroll area hides does not count.
 */
const BANDS = `(() => {
  const column = document.querySelector('[data-testid="rv-plan"]'), scroll = column.querySelector('[data-testid="rv-plan-scroll"]');
  const box = column.getBoundingClientRect(), view = scroll.getBoundingClientRect(), seen = [];
  for (const e of column.querySelectorAll('*')) {
    const drawn = e.matches('button, input, bx-icon, bx-tag, .bx-cal-day') || [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (!drawn || !e.checkVisibility()) continue;
    const r = e.getBoundingClientRect(), edge = scroll.contains(e) ? view : box;
    const top = Math.max(r.top, edge.top), bottom = Math.min(r.bottom, edge.bottom);
    if (bottom > top) seen.push([top, bottom]);
  }
  const bands = [];
  let at = box.top;
  for (const [top, bottom] of [...seen.sort((a, b) => a[0] - b[0]), [box.bottom, box.bottom]]) {
    if (top > at) bands.push(Math.round(top - at));
    at = Math.max(at, bottom);
  }
  return bands;
})()`;

const PANELS = ['rv-run', 'rv-plan-frame', 'rv-plan-planned', 'rv-plan-unplanned'];

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the River's right column is the mock's four panels (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const fixture = await riverMock({ language, clock: CLOCK });
    const plan = `document.querySelector('[data-testid="rv-plan"]')`;
    const card = (id) => `${plan}.querySelector('bx-card[data-testid="${id}"]')`;
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        await until(`!!${plan}?.querySelector('bx-calendar')`, 10000);

        // Four Bricks cards, one above the other, in the mock's order; a heading on each but the calendar's.
        const panels = await evaluate(
          `[...${plan}.querySelectorAll('bx-card')].map((c) => [c.dataset.testid, c.querySelector('.bx-card-title')?.textContent.trim() ?? ''])`,
        );
        assert.deepEqual(
          panels,
          PANELS.map((id, i) => [id, w.heads[i]]),
        );
        // F-181-T49: NERV's own rule draws the quiet cards' titles a step larger than Bricks does.
        const sizes = await evaluate(
          `(() => { const at = (e) => parseFloat(getComputedStyle(e).fontSize); const p = document.createElement('i'); ${plan}.append(p);
            const token = (n) => ((p.style.fontSize = 'var(' + n + ')'), at(p));
            const seen = { titles: [...${plan}.querySelectorAll('bx-card.bx-card-quiet .bx-card-title')].map(at), md: token('--bx-font-size-md'), sm: token('--bx-font-size-sm') };
            p.remove(); return seen; })()`,
        );
        assert.ok(sizes.md > sizes.sm, JSON.stringify(sizes));
        assert.deepEqual(sizes.titles, [sizes.md, sizes.md, sizes.md]);
        // The calendar's card holds the calendar, named by its own label (one landmark, not two of one name).
        assert.ok(
          await evaluate(
            `[...${card('rv-plan-frame')}.querySelectorAll('bx-calendar [aria-label]')].some((e) => e.getAttribute('aria-label') === ${JSON.stringify(w.calendar)})`,
          ),
          'the calendar in its card',
        );
        assert.deepEqual(
          await evaluate(
            `[...${card('rv-plan-frame')}.querySelectorAll('bx-calendar button')].map((e) => e.textContent.trim()).filter((s) => ${JSON.stringify([...WORDS.en.views, ...WORDS.it.views])}.includes(s))`,
          ),
          w.views,
          "the calendar's views in the page's language",
        );
        const tops = await evaluate(
          `[...${plan}.querySelectorAll('bx-card')].map((c) => c.getBoundingClientRect().top)`,
        );
        assert.ok(
          tops.every((t, i) => i === 0 || t > tops[i - 1]),
          `one above the other: ${JSON.stringify(tops)}`,
        );

        // Run: its head says it is the Timeline's setting; no select; ⋯ on the row sets the agents.
        assert.equal(await evaluate(`${card('rv-run')}.querySelector('.bx-card-meta').textContent.trim()`), w.runMeta);
        assert.equal(await evaluate(`${card('rv-run')}.querySelectorAll('select').length`), 0);
        assert.equal(await evaluate(`document.querySelector('[data-testid="rv-queues"]').dataset.queues`), '2');
        const rows = await evaluate(
          `[...${card('rv-run')}.querySelectorAll('[data-testid="rv-run-row"] summary')].map((s) => s.textContent.trim())`,
        );
        // The fixture sets the later run 14 h from its start: today or tomorrow, at an hour that depends on the time zone.
        assert.match(rows[1], w.later);
        await evaluate(`document.querySelector('[data-testid="rv-queues"] button').click()`);
        await until(`!!document.querySelector('[role="menu"] [role="menuitem"]')`, 5000);
        await evaluate(
          `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((m) => m.textContent.includes(${JSON.stringify(w.agents)})).click()`,
        );
        await until(`document.querySelector('[data-testid="rv-queues"]').dataset.queues === '3'`, 5000);
        await until(`document.querySelectorAll('[data-testid="wg-river"] .bx-rv-head').length >= 3`, 5000);

        // The calendar: today picked on open, its slots under it, "clicked day" at the right.
        const day = `${card('rv-plan-frame')}.querySelector('[data-testid="rv-plan-day"]')`;
        assert.equal(await evaluate(`${day}.querySelector('.rp-head').textContent.trim()`), w.today);
        assert.equal(await evaluate(`${day}.querySelector('.rp-meta').textContent.trim()`), w.picked);
        assert.ok(
          await evaluate(`${day}.querySelectorAll('[data-testid="rv-slot"]').length > 0`),
          'the day lists its slots',
        );

        // B-326-T01 (owner 2026-12-16): in the narrow column a night and a session are icons, with no cut word; their
        // name and their hover say when they start.
        const chips = await evaluate(
          `[...${card('rv-plan-frame')}.querySelectorAll('.bx-cal-chip')].map((c) => ({ title: c.title, name: c.getAttribute('aria-label'),
            icon: !!c.querySelector('bx-icon')?.getClientRects().length,
            cut: [...c.querySelectorAll('.bx-cal-chip-time, .bx-cal-chip-words')].some((x) => x.getClientRects().length && x.scrollWidth > x.clientWidth + 1) }))`,
        );
        assert.ok(chips.length >= 3, JSON.stringify(chips));
        for (const c of chips) {
          assert.match(c.title, /^\d{2}:\d{2}\b/, JSON.stringify(c));
          assert.match(c.name, /^\d{2}:\d{2}\b/, JSON.stringify(c));
          assert.deepEqual([c.icon, c.cut], [true, false], JSON.stringify(c));
        }

        // B-326-T01: no empty band in the column, its sections at their top or their end: none as high as a calendar's
        // day (the paddings and edges between two cards are less).
        const dayHeight = await evaluate(`${plan}.querySelector('.bx-cal-day').getBoundingClientRect().height`);
        for (const end of [false, true]) {
          await evaluate(
            `(() => { const s = ${plan}.querySelector('[data-testid="rv-plan-scroll"]'); s.scrollTop = ${end} ? s.scrollHeight : 0; })()`,
          );
          const bands = await evaluate(BANDS);
          assert.ok(Math.max(...bands) < dayHeight, `${JSON.stringify(bands)}, a day is ${dayHeight} px`);
        }

        // Planned: "N slots"; each slot a card with its steps as chips, or "Drop steps here".
        assert.match(
          await evaluate(`${card('rv-plan-planned')}.querySelector('.bx-card-meta').textContent.trim()`),
          w.slots,
        );
        const slots = await evaluate(
          `[...${card('rv-plan-planned')}.querySelectorAll('[data-testid="rv-slot"]')].map((s) => [s.querySelectorAll('bx-tag').length, s.querySelector('.rp-drop')?.textContent.trim() ?? ''])`,
        );
        assert.ok(slots.length >= 2, JSON.stringify(slots));
        for (const [chips, drop] of slots) assert.ok(chips > 0 || drop === w.drop, JSON.stringify(slots));
        assert.ok(
          slots.some(([chips]) => chips > 0),
          'a slot shows its steps as chips',
        );

        // Unplanned: "steps to place · N" in its head, the hint under its steps.
        assert.match(
          await evaluate(`${card('rv-plan-unplanned')}.querySelector('.bx-card-meta').textContent.trim()`),
          w.unplanned,
        );
        assert.match(
          await evaluate(
            `[...${card('rv-plan-unplanned')}.querySelectorAll('.bx-card-body > *')].at(-2)?.textContent.trim() ?? ''`,
          ),
          w.hint,
        );

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-plan"]')), { violations: [], undecided: [] });

        // On a phone Plan opens the same four panels full screen.
        await b.page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await until(`!!document.querySelector('[data-testid="rv-plan-open"]')`, 10000);
        await evaluate(`document.querySelector('[data-testid="rv-plan-open"]').click()`);
        await until(`!!document.querySelector('.rv-plan-full')`, 5000);
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('.rv-plan-full bx-card')].map((c) => c.dataset.testid)`),
          PANELS,
        );
      });
    } finally {
      fixture.close();
    }
  });
}

// F-181-T32 (owner 2026-12-13, "2 ok"): while a batch panel takes the right column, a one-line Run summary stays at
// its top, the runs and the queues in parallel in words; a click (a button: Enter too) opens the Run panel in place
// of the batch panel and gives it the focus.
const LINE = {
  en: /^Run · 2 queues in parallel · Start 1 agent at (?:today|tomorrow) \d\d:\d\d · Q-03$/,
  it: /^Esecuzione · 2 code in parallelo · Avvia 1 agente alle (?:oggi|domani) \d\d:\d\d · Q-03$/,
};
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `a one-line Run summary tops the batch panel and opens the Run panel (${language})`,
    { timeout: 180000 },
    async () => {
      const fixture = await riverMock({ language, clock: CLOCK });
      try {
        await browser(async (b) => {
          const { evaluate, until } = b;
          await fixture.open(b);
          await evaluate(`document.querySelector('[data-testid="wg-river"] [data-batch-id="q1-b1"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          const line = `document.querySelector('[data-testid="rv-run-line"]')`;
          assert.equal(await evaluate(`${line}.tagName`), 'BUTTON');
          assert.match(await evaluate(`${line}.textContent.trim()`), LINE[language]);
          assert.ok(
            await evaluate(
              `${line}.getBoundingClientRect().bottom <= document.querySelector('[data-testid="rv-panel"]').getBoundingClientRect().top`,
            ),
            'the line sits above the batch panel',
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="rv-run-line"]')), { violations: [], undecided: [] });
          await evaluate(`${line}.click()`);
          await until(
            `!document.querySelector('[data-testid="rv-panel"]') && !!document.querySelector('[data-testid="rv-run"]')`,
            5000,
          );
          await until(`!!document.activeElement?.closest('[data-testid="rv-run"]')`, 5000);
        });
      } finally {
        fixture.close();
      }
    },
  );
}

// F-181-T30: every run row has Ask Misato; it opens the Workshop's chat about that row's agents (its About line).
const ABOUT = {
  en: /^About: Workshop · Start 1 agent at (?:today|tomorrow) \d\d:\d\d · Q-03: Q-03 · claude$/,
  it: /^Riguardo a: Workshop · Avvia 1 agente alle (?:oggi|domani) \d\d:\d\d · Q-03: Q-03 · claude$/,
};
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`each run row asks Misato about its agents (${language})`, { timeout: 180000 }, async () => {
    const fixture = await riverMock({ language, clock: CLOCK });
    try {
      await browser(async (b) => {
        const { evaluate, until } = b;
        await fixture.open(b);
        const rows = `[...document.querySelectorAll('[data-testid="rv-run-row"]')]`;
        await until(`${rows}.length === 2`, 10000);
        // The later row opens; it has its own Ask Misato, one line.
        await evaluate(`${rows}[1].querySelector('summary').click()`);
        await until(`!!${rows}[1].querySelector('[data-testid="rv-ask"]')`, 5000);
        assert.equal(await evaluate(`${rows}.filter((r) => r.querySelector('[data-testid="rv-ask"]')).length`), 2);
        await evaluate(`${rows}[1].querySelector('[data-testid="rv-ask"]').click()`);
        await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-panel')`, 5000);
        await until(`/claude/.test(document.querySelector('[data-testid="wc-chat"]')?.innerText ?? '')`, 5000);
        const chat = await evaluate(`document.querySelector('[data-testid="wc-chat"]').innerText`);
        assert.match(chat.split('\n').find((l) => ABOUT[language].test(l)) ?? chat, ABOUT[language]);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-run"]')), { violations: [], undecided: [] });
      });
    } finally {
      fixture.close();
    }
  });
}

// F-181-T38 (mock2-1440.png): a slot's chips are the pool's, "▪ 🅰 F-001-T60 · 1 h": a square in the area's colour, the
// project's icon for its name (which a screen reader still hears); a night says what it runs on, a session how many of
// its checks are done.
const NIGHT_MODEL = runnerModels('antigravity')[1];
const SLOT_WORDS = {
  en: { night: /^Night run /, session: /^Owner session /, one: / · 1 check done$/ },
  it: { night: /^Notte /, session: /^Sessione tua /, one: / · 1 controllo fatto$/ },
};
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `slot cards name the project, the area, the model and the checks done (${language})`,
    { timeout: 180000 },
    async () => {
      const w = SLOT_WORDS[language];
      const step = (/** @type {number} */ n) => `alpha:F-001-T${n}`;
      const fixture = await riverMock({
        language,
        clock: CLOCK,
        checked: [70, 71, 72],
        setup(store) {
          store.queues().setNight(8, { runner: 'antigravity', model: NIGHT_MODEL, from: '23:00', to: '00:00' });
          store.queues().setNight(7, { runner: 'claude', from: '22:00', to: '01:00' });
          store.forecastSettings().save({
            ...store.forecastSettings().get(),
            confirmed: {
              'alpha:F-001-T06': '2026-12-07',
              [step(70)]: '2026-12-07',
              // Kept for another hour, and for another day: not this session's.
              [step(71)]: '2026-12-07',
              [step(72)]: '2026-12-08',
            },
            times: { [step(71)]: '10:00' },
          });
        },
      });
      const slotsIn = (/** @type {string} */ id) =>
        `[...document.querySelectorAll('[data-testid="${id}"] [data-testid="rv-slot"]')].map((s) => ({
        head: s.querySelector('.rp-slot-head').textContent.trim(),
        chips: [...s.querySelectorAll('bx-tag')].map((c) => {
          const square = c.querySelector('.rp-chip-area'), hidden = c.querySelector('.sr-only');
          return { text: c.textContent.replace(/\\s+/g, ' ').trim(), hidden: hidden?.textContent ?? '',
            icon: c.querySelector('[aria-hidden="true"]:not(.rp-chip-area)')?.textContent ?? '',
            colour: square ? getComputedStyle(square).backgroundColor : '', width: square?.getBoundingClientRect().width ?? 0 };
        }),
      }))`;
      try {
        await browser(async (b) => {
          const { evaluate, until } = b;
          const looks = async (/** @type {string} */ where) => {
            await until(`${slotsIn('rv-plan-planned')}.length >= 3`, 10000);
            // The area's colour is the one the pool's chips of the same area have: read in one go with the slots, since the
            // page takes a new colour scheme a moment after the browser has it.
            const POOL = `(() => { const e = document.createElement('i'); e.style.color = 'var(--bx-series-blue)'; document.querySelector('[data-testid="rv-plan-planned"]').append(e); const c = getComputedStyle(e).color; e.remove(); return c; })()`;
            for (const zone of ['rv-plan-planned', 'rv-plan-day']) {
              const { pool, slots } = await evaluate(`({ pool: ${POOL}, slots: ${slotsIn(zone)} })`);
              const said = `${where} ${zone} ${JSON.stringify(slots)}`;
              const chips = slots.flatMap((/** @type {{ chips: object[] }} */ s) => s.chips);
              assert.ok(chips.length >= 2, said);
              for (const c of chips) {
                assert.match(c.text, /^🅰 Alpha:F-001-T\d\d · [\d.]+ h$/, said);
                assert.deepEqual([c.icon, c.hidden, c.colour], ['🅰', 'Alpha:', pool], said);
                assert.ok(c.width >= 8, said);
              }
              for (const s of slots) assert.match(s.head, /\d · /, said);
              const heads = slots.map((/** @type {{ head: string }} */ s) => s.head);
              const nights = heads.filter((/** @type {string} */ h) => w.night.test(h));
              // A runner's own default model has no name: the runner is said alone, as in the Run block.
              assert.ok(
                nights.some((/** @type {string} */ h) => h.endsWith(` · antigravity · ${NIGHT_MODEL}`)),
                said,
              );
              assert.ok(
                nights.some((/** @type {string} */ h) => h.endsWith(' · claude')),
                said,
              );
              const sessions = heads.filter((/** @type {string} */ h) => w.session.test(h));
              assert.equal(sessions.length, 1, said);
              assert.match(sessions[0], w.one, said);
            }
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(axeRun('[data-testid="rv-plan"]')), { violations: [], undecided: [] });
            const wide = await evaluate(
              `[...document.querySelectorAll('[data-testid="rv-slot"]')].filter((s) => s.scrollWidth > s.clientWidth + 1).length`,
            );
            assert.equal(wide, 0, `${where}: a slot card scrolls sideways`);
          };
          await fixture.open(b);
          await looks('1440');
          for (const scheme of ['light', 'dark']) {
            await b.page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
            await until(`getComputedStyle(document.documentElement).colorScheme === '${scheme}'`, 5000);
            await looks(scheme);
          }
          await b.page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await until(`!!document.querySelector('[data-testid="rv-plan-open"]')`, 10000);
          await evaluate(`document.querySelector('[data-testid="rv-plan-open"]').click()`);
          await until(`!!document.querySelector('.rv-plan-full [data-testid="rv-slot"]')`, 5000);
          await looks('390');
        });
      } finally {
        fixture.close();
      }
    },
  );
}
