// @ts-check
// F-164-T87: at 1440x900 the treemap takes the height the window leaves: its bottom is inside the window and neither
// the page nor the steps view scrolls; the breadcrumb, Colour by and the legend share one line under the toolbar, with
// no blank band. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

test('the treemap fits the window and its controls share one line', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-tmfit-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-tmfit-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const node = (n, repo) => ({
    id: `${repo}:F-001-T0${n}`,
    repo,
    stepId: `F-001-T0${n}`,
    parent: 'F-001',
    kind: 'step',
    title: `Invented step ${n}`,
    status: 'planned',
    state: 'available',
    areas: ['core'],
    area: 'core',
    remainingHours: n,
    dependsOn: [],
    source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [node(1, 'alpha'), node(2, 'alpha'), node(3, 'beta')],
    edges: [],
    repos: [
      { id: 'alpha', emoji: null, label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
  });
  const token = 'm'.repeat(32);
  const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      await page('Emulation.setDeviceMetricsOverride', {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
      await until(`!!document.querySelector('[data-testid="wg-layout-treemap"] button')`, 30000);
      await evaluate(`document.querySelector('[data-testid="wg-layout-treemap"] button').click()`);
      await until(`document.querySelectorAll('[data-testid="wg-head-project"]').length === 2`, 10000);
      await new Promise((done) => setTimeout(done, 300));
      const m = await evaluate(`(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const view = document.querySelector('[data-testid="wg-view"]');
        const wrap = box('[data-testid="wg-svg-wrap"]');
        const crumb = box('.wg-crumbs'), colour = box('[data-testid="wg-tm-colour"]'), bar = box('[data-testid="wg-bar"]');
        return {
          bottom: wrap.bottom <= innerHeight,
          page: document.documentElement.scrollHeight <= innerHeight,
          view: view.scrollHeight <= view.clientHeight + 1,
          line: crumb.top < colour.bottom && crumb.bottom > colour.top,
          band: Math.round(Math.min(crumb.top, colour.top) - bar.bottom),
        };
      })()`);
      assert.equal(m.bottom, true, 'the treemap ends inside the window');
      assert.equal(m.page, true, 'the page does not scroll');
      assert.equal(m.view, true, 'the steps view does not scroll');
      assert.equal(m.line, true, 'the breadcrumb and Colour by on one line');
      assert.ok(m.band <= 16, `no blank band under the toolbar (${m.band} px)`);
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
