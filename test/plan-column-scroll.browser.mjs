// @ts-check
// B-348-T01: the river's plan column scrolls Planned and Unplanned under its calendar (.rp-scroll). At 1440 x 900 px,
// with one planned step, that area overflows with nothing focusable in it, so axe named it
// scrollable-region-focusable: a keyboard user could not scroll it. The area itself is reachable by keyboard and named,
// and axe on the plan column is clean. Italian and English. In Chrome (run `npm run build` first). Neutral invented
// data.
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

const FOCUSABLE = 'a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the plan column's scroll area is reachable by keyboard (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-pscroll-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-pscroll-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const area = `document.querySelector('[data-testid="rv-plan"] [data-testid="rv-plan-scroll"]')`;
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
        await until(`document.documentElement.lang === '${language}'`, 30000);
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
        await until(`!!${area}`, 10000);
        await new Promise((done) => setTimeout(done, 300));
        // The case the bug names: the area overflows and holds nothing focusable.
        assert.ok(await evaluate(`${area}.scrollHeight > ${area}.clientHeight`), 'the scroll area overflows');
        assert.equal(await evaluate(`${area}.querySelectorAll(${JSON.stringify(FOCUSABLE)}).length`), 0);
        // A keyboard user reaches it, and it is named.
        assert.equal(await evaluate(`${area}.tabIndex`), 0, 'the scroll area is in the tab order');
        assert.ok(await evaluate(`!!${area}.getAttribute('aria-label')`), 'the scroll area is named');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(
          await evaluate(axeRun('[data-testid="rv-plan"]')),
          { violations: [], undecided: [] },
          'axe on the plan column at 1440 x 900 px',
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
  });
}
