// @ts-check
// F-164-T30: the Workshop is the one planning page, in Chrome (run `npm run build` first). /workshop shows the
// Workshop with its tabs (Steps, Order, Charts) in the same signed-in shell, filling the window: the view takes
// the full width and the height below the page bar and scrolls inside, never the page; the same on the phone. The
// dashboard at /full keeps a short status of the index and a link to the Workshop. Axe clean. Neutral invented data.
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

const AXE = axeRun('main');
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'the Workshop page fills the window; the dashboard keeps a short status and a link',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-wspage-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-wspage-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    // A long chain: the graph is far taller than the window.
    const ids = Array.from({ length: 30 }, (_, i) => `alpha:F-001-T${String(i + 1).padStart(2, '0')}`);
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: ids.map((id, i) => ({
        id,
        repo: 'alpha',
        stepId: id.split(':')[1],
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${i + 1}`,
        state: i ? 'locked' : 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: i ? [ids[i - 1]] : [],
      })),
      edges: ids.slice(1).map((id, i) => ({ from: ids[i], to: id, crossRepo: false })),
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      // B-277: the status read answers late, as on the loaded CI runner of #1279, so a test that reads the card
      // once, right after its link appears, misses the status. The snapshot is five minutes before the answer.
      liveIndex: async () => {
        await new Promise((done) => setTimeout(done, 1_500));
        return {
          state: 'ready',
          screen: 'http://127.0.0.1:7380/',
          snapshot: new Date(Date.now() - 5 * 60_000).toISOString(),
          unknown: [{ repo: 'gamma', reason: 'no BACKLOG.md' }],
        };
      },
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'w'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const code = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    /** The view box: its width against the window, whether it ends inside the window, whether it scrolls inside. */
    const view = `(() => {
    const v = document.querySelector('[data-testid="wg-view"]');
    const r = v.getBoundingClientRect();
    return {
      wide: r.width >= innerWidth * 0.6,
      fits: r.bottom <= innerHeight + 1,
      scrolls: v.scrollHeight > v.clientHeight + 10,
      pageStill: document.documentElement.scrollWidth <= innerWidth + 1,
    };
  })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 800,
          deviceScaleFactor: 1,
          mobile: false,
        });
        // The dashboard: a short status and a link; the Workshop's tabs are not on it.
        await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
        await until(`!!document.querySelector('nerv-live-index-card [data-testid="li-open-workshop"]')`, 30000);
        // The link is drawn at once; the status follows the index read (on a slow runner after the link).
        await until(`/Snapshot age/.test(document.querySelector('nerv-live-index-card').textContent)`, 30000);
        assert.equal(
          await evaluate(`!!document.querySelector('nerv-live-index-card [data-testid="li-tab-graph"]')`),
          false,
        );
        assert.match(
          await evaluate(`document.querySelector('nerv-live-index-card').textContent.replace(/\\s+/g, ' ')`),
          /Snapshot age: [56] min.*Projects not readable: their work is unknown, not none: gamma/,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the dashboard');

        // The link opens the Workshop page in the same signed-in app, its tabs first.
        await evaluate(`document.querySelector('[data-testid="li-open-workshop"]').click()`);
        await until(
          `location.pathname === '/workshop' && !!document.querySelector('[data-testid="li-tab-graph"]')`,
          30000,
        );
        assert.equal(await evaluate(`document.title`), 'NERV · Workshop');
        assert.deepEqual(
          await evaluate(`[...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent.trim())`),
          // B-221: Your turn became its own tab (F-164-T52) and Summary replaced Charts (F-166-T13), both deliberately.
          ['Steps', 'Your turn (0)', 'Order', 'Summary'],
        );
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="ws-back"][href="/full"]')`), true);
        assert.equal(await evaluate(`!!document.querySelector('nerv-coding-jobs-card')`), false, 'only the Workshop');

        // The graph, every step shown, fills the window and scrolls inside; the page does not.
        // B-261: the view switch renders after the tabs; wait for it before pressing it.
        await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        // B-221: on CI the view switch could land after the click and fold the steps again; Expand all only ever
        // expands, so it is pressed again while waiting.
        await until(
          `(document.querySelector('[data-testid="wg-expand-all"] button')?.click(), document.querySelectorAll('.wg-node-box').length >= 20)`,
          10000,
        );
        assert.deepEqual(await evaluate(view), { wide: true, fits: true, scrolls: true, pageStill: true });
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Workshop page');

        // A fresh load of /workshop opens it directly; on the phone the view still fits and scrolls inside.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
        await until(`!!document.querySelector('[data-testid="wg-view"]')`, 30000);
        // B-261: the view switch renders after the tabs; wait for it before pressing it.
        await until(`!!document.querySelector('[data-testid="wg-view-graph"] button')`, 30000);
        await evaluate(`document.querySelector('[data-testid="wg-view-graph"] button').click()`);
        await until(`document.querySelectorAll('.wg-node-box').length >= 20`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-view"]').scrollIntoView({ block: 'start' })`);
        const phone = await evaluate(view);
        assert.equal(phone.scrolls, true, 'the view scrolls inside on the phone');
        assert.equal(phone.fits, true, 'the view ends inside the screen');
        assert.equal(phone.pageStill, true, 'no sideways scroll');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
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
