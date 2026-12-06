// @ts-check
// F-164-T50, F-164-T68: on a wide screen the Workshop fills the window and the page never scrolls: the side column
// (Now, areas, order, runway) and the steps view each scroll inside themselves, and the steps view takes all the
// height the header and toolbar leave, at 1440x900 and 1440x1000; on the phone the side column keeps its place above
// the steps in one scrolling column. In Chrome (run `npm run build` first). Neutral invented data.
// F-164-T68 (deliberate, owner 2026-12-05, "whole page not scrollable"): the wide page no longer scrolls.
// B-235 (owner 2026-12-05, "page scrollable, on \"simple view\" background"): in every theme and mode the page is
// exactly the window's height: visually hidden text (position: absolute) out of view inside a panel had the page
// itself as its box, so it stretched the page below the Workshop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

test(
  'the side column stays in view on a wide screen and above the steps on the phone',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-side-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-side-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const ids = Array.from({ length: 40 }, (_, i) => `F-${String(i + 1).padStart(3, '0')}-T01`);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: ids.map((id, i) => ({
        id: `alpha:${id}`,
        repo: 'alpha',
        stepId: id,
        parent: id.slice(0, 5),
        kind: 'step',
        title: `Invented step ${i + 1}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: i ? [`alpha:${ids[i - 1]}`] : [],
        source: { file: `docs/work/tasks/${id}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const area = (rank, id) => ({
      rank,
      ref: `alpha:${id}`,
      repo: 'alpha',
      id,
      title: `Area ${id}`,
      known: true,
      done: 0,
      open: 1,
      hoursLeft: 1,
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: Array.from({ length: 30 }, (_, i) => area(i + 1, `a${i + 1}`)),
      }),
      workshopViews: () => ({
        get: () => ({ showDone: false, expanded: true }),
        save: (v) => v,
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const side = `document.querySelector('.wg-side')`;
    const steps = `document.querySelector('nerv-work-graph')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node-box') && !!${side}`, 30000);

        // Wide: the page is the window's height and never scrolls; the column and the steps scroll inside themselves.
        for (const height of [900, 1000]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await until(`innerHeight === ${height}`, 5000);
          const wide = await evaluate(
            `(() => { const v = document.querySelector('[data-testid="wg-view"]').getBoundingClientRect(); const r = ${side}.getBoundingClientRect(); return { page: document.documentElement.scrollHeight, h: innerHeight, top: r.top, bottom: r.bottom, scrolls: ${side}.scrollHeight > ${side}.clientHeight, view: v.bottom, viewScrolls: document.querySelector('[data-testid="wg-view"]').scrollHeight > document.querySelector('[data-testid="wg-view"]').clientHeight }; })()`,
          );
          const said = JSON.stringify(wide);
          assert.ok(wide.page <= wide.h + 1, `the page does not scroll: ${said}`);
          assert.ok(wide.top >= 0 && wide.bottom <= wide.h + 1, `the column fits the window: ${said}`);
          assert.equal(wide.scrolls, true, `thirty areas scroll inside the column: ${said}`);
          assert.ok(wide.view <= wide.h + 1 && wide.view >= wide.h - 48, `the steps view fills to the bottom: ${said}`);
          assert.equal(wide.viewScrolls, true, `forty steps scroll inside the view: ${said}`);
        }
        // B-235: every theme and mode, a roomy and a small window: the page is the window's height, nothing below it.
        for (const theme of ['simple', 'eva']) {
          for (const mode of ['dark', 'light']) {
            await evaluate(
              `localStorage.setItem('nerv.workspace.theme', JSON.stringify({ theme: '${theme}', mode: '${mode}', accent: 'orange' }))`,
            );
            await page('Page.reload', {});
            await until(`!!document.querySelector('.wg-node-box') && !!${side}`, 30000);
            for (const [width, height] of [
              [1440, 900],
              [800, 600],
            ]) {
              await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
              await until(`innerHeight === ${height} && !!document.querySelector('.wg-node-box')`, 5000);
              assert.equal(
                await evaluate(`document.documentElement.scrollHeight`),
                height,
                `${theme} · ${mode} at ${width}x${height}: the page is the window's height`,
              );
            }
          }
        }
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(AXE_SOURCE);
        // Text out of view inside the column's own scroll is undecided for axe; textContrast measures it instead.
        assert.deepEqual(
          await evaluate(
            axeRun('nerv-live-index-card', { '.wg-side': 'out of view in its own scroll; measured by textContrast' }),
          ),
          { violations: [], undecided: [] },
          'axe',
        );
        assert.deepEqual(await evaluate(textContrast('.wg-side')), [], 'side column text contrast');

        // Phone: one column, the side above the steps, scrolling with the page.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 800,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await evaluate(`window.scrollTo(0, 0)`);
        await until(`${side}.getBoundingClientRect().bottom <= ${steps}.getBoundingClientRect().top`, 5000);
        assert.equal(
          await evaluate(`getComputedStyle(${side}).position`),
          'static',
          'on the phone it scrolls with the page',
        );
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
