// @ts-check
// B-348: the River's plan column scrolls Planned and Unplanned. With nothing focusable in it (no session kept, no owner
// step to place) a keyboard user could not scroll it: axe named it scrollable-region-focusable. At 1440 px, with
// its content overflowing, the scroll area passes axe in Italian and English. F-261-T01 (deliberate change): beside the
// River that area is the body of a dock's panel. In Chrome (run `npm run build` first). Neutral invented data.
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

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the plan column's scroll area is reachable by keyboard (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-plan-scroll-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-plan-scroll-home-'));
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
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    const scroll = '[data-panel="unplanned"] .bx-dock-body';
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
        await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
        await until(`document.documentElement.lang === '${language}'`, 10000);
        await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
        await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
        await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
        await until(`!!${q(scroll)}`, 10000);
        // The case the bug needs: the area overflows, its panel made as low as it goes with its own handle, and holds
        // nothing a keyboard can reach.
        await evaluate(
          `${q('[data-panel="unplanned"] .bx-dock-height')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))`,
        );
        await until(`${q(scroll)}.scrollHeight > ${q(scroll)}.clientHeight + 1`, 5000);
        assert.equal(
          await evaluate(
            `[...${q(scroll)}.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter((e) => e.tabIndex >= 0 && e !== ${q(scroll)}).length`,
          ),
          0,
          'nothing focusable inside',
        );
        // The dock lets the keyboard into a panel's body once it overflows.
        await until(`${q(scroll)}.tabIndex === 0`, 5000);
        await evaluate(AXE_SOURCE);
        // Text cut at the area's edge is no contrast axe can read; the River's other tests read it whole.
        assert.deepEqual((await evaluate(axeRun(scroll))).violations, [], 'axe at 1440 px');
        await evaluate(`${q(scroll)}.focus()`);
        await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
        await until(`${q(scroll)}.scrollTop > 0`, 5000);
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
