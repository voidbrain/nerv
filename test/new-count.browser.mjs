// @ts-check
// F-258-T10: once hours are counted from real work, the Summary and the Timeline each say it once, in words: the day and
// the old figure. Italian and English; axe clean; no sideways scroll at phone width. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CLOCK = pinClock();
const SAID = {
  en: / 1 h; counted as before it was 6 h\..*not finished work/,
  it: / 1 h; contato come prima era 6 h\..*non è lavoro finito/,
};
const NO_DATE = {
  en: 'not enough finished steps yet for a date: 0 of 5',
  it: 'non ci sono ancora abbastanza passi finiti per una data: 0 su 5',
};
const q = (/** @type {string} */ sel) => `document.querySelector(${JSON.stringify(sel)})`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Summary and the Timeline say that hours are counted anew (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-new-count-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-new-count-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [1, 2].map((n) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        agentHours: 0.5,
        remainingHours: 0.5,
        hoursFrom: 'samples',
        hoursRecount: { on: '2026-12-01', before: 3 },
        areas: ['core'],
        area: 'core',
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:core',
            repo: 'alpha',
            id: 'core',
            title: 'Invented core',
            known: true,
            done: 0,
            implemented: 0,
            open: 2,
            hoursLeft: 1,
          },
        ],
      }),
    });
    const token = 'd'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        for (const [open, view, place] of [
          ['[data-testid="wg-view-timeline"] button', 'nerv-timeline', '[data-testid="tl-last"]'],
          ['[data-testid="li-tab-summary"]', 'nerv-summary-panel', '[data-testid="sm-no-date"]'],
        ]) {
          await until(`!!${q(open)}`, 30000);
          await evaluate(`${q(open)}.click()`);
          const note = `${view} [data-testid="new-count"]`;
          await until(`!!${q(note)}`, 15000);
          assert.match(await evaluate(`${q(note)}.textContent.trim()`), SAID[language]);
          assert.equal(await evaluate(`document.querySelectorAll(${JSON.stringify(note)}).length`), 1, 'once');
          // No step was measured: the place of the date says so, and no bar and no cell says a day.
          await until(`!!${q(`${view} ${place}`)}`, 15000);
          assert.ok((await evaluate(`${q(`${view} ${place}`)}.textContent`)).includes(NO_DATE[language]));
          assert.equal(await evaluate(`!!${q('nerv-timeline [data-testid="bx-gantt-bar"]')}`), false);
          await evaluate(AXE_SOURCE);
          assert.deepEqual((await evaluate(axeRun(`${view} ${place}`))).violations, [], `axe of the place in ${view}`);
          assert.deepEqual((await evaluate(axeRun(note))).violations, [], `axe in ${view}`);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 740,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 120));
          assert.equal(await evaluate(`${q(note)}.getBoundingClientRect().right <= window.innerWidth`), true);
          await page('Emulation.clearDeviceMetricsOverride');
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
