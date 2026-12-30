// @ts-check
// F-170-T37: the Timeline opens on today, not on the oldest finished area; its rows go in the solution's order, by what
// starts next or by what closes next, kept on the device; the finished areas share one muted, folded row at the end.
// Italian and English, at 1440 and 390 px; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
/** Days the finished areas closed on, before the pinned clock's day. */
const OLD = ['2026-12-01', '2026-12-03'];
const WORDS = {
  en: { orders: ["The solution's", 'Starts next', 'Closes next'], closed: 'Closed', today: '7 Dec' },
  it: { orders: ['Della soluzione', 'Chi parte prima', 'Chi chiude prima'], closed: 'Chiuse', today: '7 dic' },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline opens on today and orders its rows (${language})`, { timeout: 180000 }, async () => {
    const words = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-tl-order-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-tl-order-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (/** @type {number} */ n, /** @type {string} */ area, /** @type {number} */ hours, over = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: [area],
      area,
      remainingHours: hours,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...over,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      // One queue in placement order: core starts first and closes last, docs closes first.
      nodes: [
        ...measuredSteps(),
        node(1, 'core', 1, { placement: 1, areaRank: 2 }),
        node(2, 'docs', 1, { placement: 2, areaRank: 3 }),
        node(3, 'misc-work', 1, { placement: 3, areaRank: 1 }),
        node(4, 'core', 9, { placement: 4, areaRank: 2 }),
        node(5, 'old', 0, { state: 'done', status: 'closed', closedOn: OLD[0], implementedOn: OLD[0] }),
        node(6, 'older', 0, { state: 'done', status: 'closed', closedOn: OLD[1], implementedOn: OLD[1] }),
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🅰', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const gantt = 'nerv-timeline bx-gantt';
    const groups = `[...document.querySelectorAll('${gantt} [data-gantt-group]')].map((g) => g.dataset.ganttGroup)`;
    const pick = (/** @type {string} */ id, /** @type {string} */ value) =>
      `(() => { const s = ${q(`[data-testid="${id}"] select`)}; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        const open = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
          await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
          await until(`!!${q(`${gantt} [data-gantt-group="core"]`)}`, 10000);
        };
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await open();
          await evaluate(pick('tl-order', 'solution'));
          if (width === 1440) {
            assert.deepEqual(
              await evaluate(`[...${q('[data-testid="tl-order"] select')}.options].map((o) => o.textContent.trim())`),
              words.orders,
            );
          }
          // Today is the first day of the window; the finished areas are one folded row, the last.
          assert.equal(await evaluate(`${q(`${gantt} .bx-gantt-tick`)}.textContent.trim()`), words.today);
          assert.deepEqual(await evaluate(groups), ['misc-work', 'core', 'docs', 'closed']);
          assert.match(
            await evaluate(`${q(`${gantt} [data-gantt-group="closed"]`)}.innerText`),
            new RegExp(words.closed),
          );
          assert.equal(await evaluate(`${q(`${gantt} [data-gantt-group="closed"]`)}.ariaExpanded`), 'false');

          await evaluate(pick('tl-order', 'starts'));
          await until(`${groups}.join() === 'core,docs,misc-work,closed'`, 5000);
          await evaluate(pick('tl-order', 'closes'));
          await until(`${groups}.join() === 'docs,misc-work,core,closed'`, 5000);
          // An area the owner opened stays open when the order changes.
          await evaluate(`${q(`${gantt} [data-gantt-group="docs"]`)}.click()`);
          await evaluate(pick('tl-order', 'starts'));
          await until(`${groups}.join() === 'core,docs,misc-work,closed'`, 5000);
          assert.equal(await evaluate(`${q(`${gantt} [data-gantt-group="docs"]`)}.ariaExpanded`), 'true');
          // The choice is kept on this device.
          await open();
          await until(`${q('[data-testid="tl-order"] select')}.value === 'starts'`, 5000);
          assert.deepEqual(await evaluate(groups), ['core', 'docs', 'misc-work', 'closed']);

          // The past is one window to the left: the finished areas' bars, muted.
          await evaluate(`${q(`${gantt} [data-gantt-group="closed"]`)}.click()`);
          await evaluate(`${q(`${gantt} [data-gantt-nav="previous"]`)}.click()`);
          await until(
            `document.querySelectorAll('${gantt} [data-gantt-row^="closed:"] [data-testid="bx-gantt-bar"]').length === 2`,
            5000,
          );
          if (process.env.PICTURE)
            writeFileSync(
              `${process.env.PICTURE}-${language}-${width}.png`,
              Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
            );
          await evaluate(`${q(`${gantt} [data-gantt-nav="today"]`)}.click()`);
          assert.equal(
            await evaluate(`document.documentElement.scrollWidth > innerWidth`),
            false,
            'no sideways scroll',
          );

          await evaluate(AXE_SOURCE);
          const MEASURED = 'textContrast(nerv-timeline)';
          assert.deepEqual(await evaluate(textContrast('nerv-timeline bx-gantt')), [], 'text contrast');
          // The parts this step changes; the calendar below is Bricks' own, and empty here.
          for (const part of ['nerv-timeline bx-gantt', 'nerv-timeline-rows-pick']) {
            const ax = await evaluate(
              axeRun(part, { '.bx-gantt-tick': MEASURED, 'button[data-gantt-group]': MEASURED }),
            );
            assert.deepEqual(ax.violations, [], `axe: ${part}`);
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
  });
}
