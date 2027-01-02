// @ts-check
// B-326-T02 (owner screenshots 2026-12-11, Timeline, Calendar, Month): the grid stopped at about half the page width,
// the Week, Month and Day off buttons ran off the right edge and every session chip read "19:00 Propo…". At 1024, 1440
// and 1600 px, Month and Week, Day cells off and on: the calendar's grid fills its section, every control stays on
// screen, and a chip shows its words (wrapped, never cut) with the full text as its name; axe. Italian and English. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
// The page's clock starts on a fixed Monday morning (B-347), so the month and week hold the planned sessions.
const MONDAY_MORNING = Date.parse('2026-12-07T08:00:00Z');
const PIN_CLOCK = `(() => {
  const RealDate = Date;
  const shift = ${MONDAY_MORNING} - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + shift); else super(...a); }
    static now() { return RealDate.now() + shift; }
  };
})();`;
const AXE = axeRun('nerv-timeline [data-testid="tl-sec-calendar"]');

// The calendar's layout at this width: how much of its section it fills (from its left edge, the week's hour gutter
// included, to its last day), controls off screen, chip words cut, session chips without their full text as a name. A
// month or day-cell chip shows its words whole (wrapped); a week card in the hour grid may end in an ellipsis with the
// whole label as its tooltip (B-297).
const MEASURE = `(() => {
  const sec = document.querySelector('nerv-timeline [data-testid="tl-sec-calendar"]');
  const cal = sec.querySelector('bx-calendar');
  const right = Math.max(...[...cal.querySelectorAll('[data-cal-day]')].map((d) => d.getBoundingClientRect().right));
  const room = sec.clientWidth - parseFloat(getComputedStyle(sec).paddingLeft) - parseFloat(getComputedStyle(sec).paddingRight);
  const off = [...sec.querySelectorAll('button, input, select')]
    .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 0.5 || r.left < -0.5); })
    .map((b) => (b.textContent || b.getAttribute('aria-label') || b.tagName).trim());
  const chips = [...cal.querySelectorAll('[data-cal-session], [data-cal-night]')].filter((c) => c.getBoundingClientRect().width > 0);
  const cut = chips.flatMap((c) =>
    [c, ...c.querySelectorAll('*')]
      .filter((e) => (e === c || e.children.length === 0) && e.textContent.trim() && e.scrollWidth > e.clientWidth + 1)
      .filter((e) => c.tagName !== 'BX-STEP-CARD' || getComputedStyle(e).textOverflow !== 'ellipsis')
      .map((e) => e.textContent.trim()),
  );
  const named = (c) => [c, ...c.querySelectorAll('[title], [aria-label]')].some((e) => ((e.getAttribute('aria-label') ?? '') + (e.getAttribute('title') ?? '')).includes(' min'));
  const unnamed = chips.filter((c) => c.dataset.calSession && !named(c)).map((c) => c.dataset.calSession);
  return { fill: (right - cal.getBoundingClientRect().left) / room, off, chips: chips.length, cut, unnamed };
})()`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Timeline calendar fills its width, keeps its controls on screen and its chips whole (${language})`,
    { timeout: 240000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-cal-width-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-cal-width-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
      // Owner checks: a proposed session each evening of the week.
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: Array.from({ length: 6 }, (_, i) => ({
          id: `alpha:${id(i + 1)}`,
          repo: 'alpha',
          stepId: id(i + 1),
          parent: 'F-001',
          kind: 'step',
          title: `Invented owner check ${i + 1}`,
          status: 'planned',
          state: 'available',
          ownerKind: 'check',
          ownerHours: 0.5,
          agentHours: 0,
          areas: ['core'],
          area: 'core',
          dependsOn: [],
          placement: i + 1,
          source: { file: `docs/work/tasks/${id(i + 1)}.json`, url: null },
        })),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'c'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${q('nerv-timeline [data-cal-view="month"]')}`, 10000);
          await evaluate(AXE_SOURCE);
          for (const width of [1024, 1440, 1600]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await until(`innerWidth === ${width}`, 10000);
            for (const planner of [false, true]) {
              const box = q('nerv-timeline [data-testid="tl-planner"] input');
              if ((await evaluate(`${box}.checked`)) !== planner) await evaluate(`${box}.click()`);
              for (const view of ['month', 'week']) {
                await evaluate(`${q(`nerv-timeline [data-cal-view="${view}"]`)}.click()`);
                await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
                await until(`document.querySelectorAll('nerv-timeline [data-cal-day]').length > 0`, 10000);
                const at = `${width} px, ${view}, day cells ${planner ? 'on' : 'off'}`;
                const m = await evaluate(MEASURE);
                assert.ok(m.fill > 0.95, `the grid fills its section at ${at}: ${JSON.stringify(m)}`);
                assert.deepEqual(m.off, [], `every control on screen at ${at}`);
                assert.deepEqual(m.cut, [], `no chip word cut at ${at}`);
                assert.deepEqual(m.unnamed, [], `every session chip named in full at ${at}`);
                assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, `axe at ${at}`);
              }
            }
            if (width === 1440) {
              await evaluate(`${q('nerv-timeline [data-cal-view="month"]')}.click()`);
              if (await evaluate(`${q('nerv-timeline [data-testid="tl-planner"] input')}.checked`))
                await evaluate(`${q('nerv-timeline [data-testid="tl-planner"] input')}.click()`);
              assert.ok((await evaluate(MEASURE)).chips > 0, 'the month shows the planned sessions');
            }
          }
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}
