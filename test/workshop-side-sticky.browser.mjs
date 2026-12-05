// @ts-check
// F-164-T50: the Workshop's side column (Now, areas, order, runway) stays in view while the page scrolls on a wide
// screen, scrolling inside itself when taller than the window; on the phone it keeps its place above the steps.
// In Chrome (run `npm run build` first). Neutral invented data.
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
        get: () => ({ showDone: false, expanded: true, hideOthers: false }),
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

        // Wide: after scrolling the page well past the column's start, its top is still in the window.
        // The steps scroll inside their own view; the page scrolls by what the card adds around them.
        await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight)`);
        await until(`window.scrollY > 300`, 5000);
        const wide = await evaluate(
          `(() => { const r = ${side}.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, scrolls: ${side}.scrollHeight > ${side}.clientHeight }; })()`,
        );
        assert.ok(wide.top >= 0 && wide.top < 100, `the column's top stays in the window: ${JSON.stringify(wide)}`);
        assert.ok(wide.bottom <= wide.h + 1, `the column fits the window: ${JSON.stringify(wide)}`);
        assert.equal(wide.scrolls, true, 'thirty areas scroll inside the column');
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
