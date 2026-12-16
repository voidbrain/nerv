// @ts-check
// B-316-T01: a column heading's collapse button draws its tooltip above the folded recaps and cards below the heading,
// not under them: while the button is hovered or focused its heading stacks above every cell. Italian and English.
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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the collapse button's heading stacks above the cells (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-foldtip-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-foldtip-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (n, extra = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [step(1), step(2, { state: 'locked' }), step(3, { state: 'locked' })],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'e'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const head = `document.querySelector('[data-testid="wg-head-col"][data-key="locked"]')`;
    const button = `${head}.querySelector('[data-testid="wg-fold"] button')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token },
          })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`!!document.querySelector('[data-testid="wg-matrix-cols"]')`, 10000);
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-matrix-cols"]'); s.value = 'state'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`!!${button}`, 15000);
        await evaluate(`${button}.focus()`);
        const z = await evaluate(`Number(getComputedStyle(${head}).zIndex)`);
        const cells = await evaluate(
          `Math.max(0, ...[...document.querySelectorAll('.wg-node, .wg-fold-recap, .wg-svg')].map((e) => Number(getComputedStyle(e).zIndex) || 0))`,
        );
        assert.ok(z > cells, `the focused heading (z-index ${z}) stacks above every cell (${cells})`);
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
