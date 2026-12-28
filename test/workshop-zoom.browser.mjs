// @ts-check
// F-205-T03 (owner 2026-12-11): the Graph's zoom is one Fit button (the whole map in view), Ctrl-scroll or a trackpad
// pinch around the pointer, and the keys + − 0 while the Graph has focus, named in Fit's tooltip; the percent buttons
// are gone and no other view shows a zoom control. Italian and English, at 1440 px; axe clean. In Chrome (run
// `npm run build` first). Neutral invented data.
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

const WORDS = {
  en: { fit: 'Fit', hint: /\+ and − zoom, 0 for normal size/ },
  it: { fit: 'Adatta', hint: /\+ e − per lo zoom, 0 per la dimensione normale/ },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Graph zooms with Fit, Ctrl-scroll and + − 0; no other view has a zoom control (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-zoom-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-zoom-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      // Sixty steps; the Graph shows its window of them.
      const node = (n) => ({
        id: `alpha:F-001-T${String(n).padStart(2, '0')}`,
        repo: 'alpha',
        stepId: `F-001-T${String(n).padStart(2, '0')}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: Array.from({ length: 60 }, (_, i) => node(i + 1)),
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (id) => `document.querySelector('[data-testid="${id}"] button')`;
      const fit = `document.querySelector('[data-testid="wg-zoom-fit"]')`;
      const scale = `Number(/scale\\(([\\d.]+)\\)/.exec(document.querySelector('[data-testid="wg-stage"]').style.transform)[1])`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-graph')} && !!document.querySelector('.wg-node[data-node-id]')`, 30000);

          // The percent buttons are gone; Fit names itself and its keys.
          for (const gone of ['wg-zoom-out', 'wg-zoom-reset', 'wg-zoom-in'])
            assert.equal(await evaluate(`!!document.querySelector('[data-testid="${gone}"]')`), false, `${gone} gone`);
          assert.equal(await evaluate(`${fit}.textContent.trim()`), WORDS[language].fit);
          assert.match(await evaluate(`${fit}.title`), WORDS[language].hint);
          assert.equal(await evaluate(scale), 1);

          // The keys, with a card focused: + bigger, − smaller, 0 normal size.
          const key = (k) =>
            `(() => { const c = document.querySelector('.wg-node[data-node-id]'); c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true })); })()`;
          await evaluate(key('-'));
          await until(`${scale} === 0.8`, 5000);
          await evaluate(key('0'));
          await until(`${scale} === 1`, 5000);
          for (const k of ['+', '+', '+']) await evaluate(key(k));
          await until(`${scale} > 1.9`, 5000);

          // Fit: every card the Graph shows in view, from a zoom that left some out.
          const outside = `(() => {
          const view = document.querySelector('[data-testid="wg-view"]').getBoundingClientRect();
          const wrap = document.querySelector('[data-testid="wg-svg-wrap"]').getBoundingClientRect();
          const bottom = Math.min(view.bottom, innerHeight), right = Math.min(wrap.right, innerWidth);
          return [...document.querySelectorAll('.wg-node[data-node-id]')].filter((c) => {
            const r = c.getBoundingClientRect();
            return r.top < wrap.top - 1 || r.left < wrap.left - 1 || r.bottom > bottom + 1 || r.right > right + 1;
          }).length;
        })()`;
          assert.ok((await evaluate(outside)) > 0, 'zoomed in, some cards are out of view');
          await evaluate(`${fit}.click()`);
          await until(`${outside} === 0`, 5000);
          // F-205-T02 (deliberate): 50 steps are drawn at a time, and Fit draws the others that come into view.
          await until(`document.querySelectorAll('.wg-node[data-node-id]').length === 60 && ${outside} === 0`, 5000);
          await evaluate(key('0'));
          await until(`${scale} === 1`, 5000);

          // Ctrl-scroll (and a pinch, which arrives as a wheel with Ctrl) zooms; a plain wheel does not.
          const wheel = (ctrlKey, deltaY) =>
            `(() => { const w = document.querySelector('[data-testid="wg-svg-wrap"]'), r = w.getBoundingClientRect(); return w.dispatchEvent(new WheelEvent('wheel', { deltaY: ${deltaY}, ctrlKey: ${ctrlKey}, clientX: r.left + 200, clientY: r.top + 100, bubbles: true, cancelable: true })); })()`;
          await evaluate(wheel(false, -40));
          assert.equal(await evaluate(scale), 1, 'a plain wheel scrolls, never zooms');
          assert.equal(await evaluate(wheel(true, -40)), false, 'Ctrl-scroll is taken by the Graph');
          await until(`${scale} > 1`, 5000);
          await evaluate(wheel(true, 40));
          await evaluate(wheel(true, 40));
          await until(`${scale} < 1`, 5000);

          // The keys and the wheel can leave the list scrolled a little: the line of what is drawn is then half out of view,
          // and axe cannot measure it. From the top it is whole.
          await evaluate(`document.querySelector('[data-testid="wg-view"]').scrollTo({ top: 0, behavior: 'instant' })`);
          await until(
            `document.querySelector('.wg-window').getBoundingClientRect().top >= document.querySelector('[data-testid="wg-view"]').getBoundingClientRect().top - 2`,
            5000,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // No other view shows a zoom control, and none keeps the Graph's zoom.
          for (const id of [
            'wg-view-tree',
            'wg-layout-matrix',
            'wg-layout-treemap',
            'wg-layout-list',
            'wg-view-timeline',
            'wg-view-river',
            'wg-view-backlog',
          ]) {
            // B-381: the River keeps the view picker.
            await until(`!!${button(id)}`, 5000);
            await evaluate(`${button(id)}.click()`);
            await until(`${button(id)}.getAttribute('aria-pressed') === 'true'`, 5000);
            assert.equal(await evaluate(`!!${fit}`), false, `${id}: no zoom control`);
            assert.equal(await evaluate(`!!document.querySelector('[data-testid^="wg-zoom"]')`), false, `${id}: none`);
            const stage = await evaluate(`!!document.querySelector('[data-testid="wg-stage"]')`);
            if (stage) assert.equal(await evaluate(scale), 1, `${id}: normal size`);
          }
          await until(`!!${button('wg-view-graph')}`, 5000);
          await evaluate(`${button('wg-view-graph')}.click()`);
          await until(`!!${fit}`, 5000);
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
