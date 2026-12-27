// @ts-check
// F-205-T02 (owner 2026-12-11: "instead of 10 or all, show more (maybe 50 at time, prefetched automatically scrolling)";
// 2026-12-27: "graph shows only 10 at time??", "why it starts with 10 before?"): the Workshop draws the steps 50 at a
// time around what is on screen, both ways, with no Previous and Next; it always opens at the start of the order, unless
// a link names a step. This replaces the window of 10 (F-164-T20, F-164-T21). With as many open steps as the owner has,
// and its drawing time (B-315). In Chrome (run `npm run build` first). Italian and English, axe, 390 px. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const TOTAL = 1700;
const POS = {
  en: (/** @type {number} */ a, /** @type {number} */ b) => `Steps ${a} to ${b} of ${TOTAL}`,
  it: (/** @type {number} */ a, /** @type {number} */ b) => `Passi da ${a} a ${b} di ${TOTAL}`,
};
const id = (/** @type {number} */ n) => `F-${String(n).padStart(4, '0')}-T01`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Workshop draws 50 steps at a time, both ways (${language})`, { timeout: 240000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-window-home-'));
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: Array.from({ length: TOTAL }, (_, i) => ({
        id: `alpha:${id(i + 1)}`,
        repo: 'alpha',
        stepId: id(i + 1),
        parent: id(i + 1).slice(0, 6),
        kind: 'step',
        title: `Invented step ${i + 1} with a title of some words`,
        status: 'planned',
        state: 'available',
        areas: [`area-${i % 30}`],
        area: `area-${i % 30}`,
        remainingHours: 1,
        dependsOn: i > 9 ? [`alpha:${id(i - 8)}`] : [],
        source: { file: `docs/work/tasks/${id(i + 1)}.json`, url: null },
      })),
      edges: Array.from({ length: TOTAL - 10 }, (_, i) => ({ from: `alpha:${id(i + 2)}`, to: `alpha:${id(i + 11)}` })),
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    let views = { showDone: false, expanded: false };
    const store = new Store(':memory:', undefined, { home });
    const order = Array.from({ length: TOTAL }, (_, i) => `alpha:${id(i + 1)}`);
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexOrder: () => ({ state: 'ready', order }),
      workshopViews: () => ({
        get: () => views,
        save: (/** @type {object} */ v) => (views = { ...views, ...v }),
      }),
    });
    const token = 'w'.repeat(32);
    const webRoot = resolve('dist/web/browser');
    const server = makeServer(store, token, { webRoot, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (/** @type {string} */ x) => `document.querySelector('[data-testid="${x}"]')`;
    const text = (/** @type {string} */ x) => `(${q(x)}?.textContent.replace(/\\s+/g, ' ').trim() ?? '')`;
    const cards = `[...document.querySelectorAll('.wg-node-box[data-node-id]')].map((e) => e.dataset.nodeId)`;
    const pos = POS[language];
    /** Brings the card of step `n`'s place into view by scrolling whatever box scrolls. */
    const scrollTo = (/** @type {string} */ to) => `(() => {
      let box = ${q('wg-svg-wrap')};
      while (box && !(box.scrollHeight > box.clientHeight + 4 && getComputedStyle(box).overflowY !== 'visible')) box = box.parentElement;
      box ??= document.scrollingElement;
      box.scrollTop = ${to};
      return box.scrollTop;
    })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const signIn = async (/** @type {string} */ path) => {
          const headers = { authorization: 'Bearer ' + token };
          const login = await (await fetch(origin + '/api/session/codes', { method: 'POST', headers })).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: `${origin}${path}#code=${login.code}` });
        };
        await signIn('/workshop');
        await until(`${text('wg-window-pos')} === ${JSON.stringify(pos(1, 50))}`, 30000);
        assert.equal((await evaluate(cards)).length, 50);
        for (const gone of ['wg-window-prev', 'wg-window-next', 'wg-stack', 'wg-stack-before'])
          assert.equal(await evaluate(`!!${q(gone)}`), false, gone);

        // Down: the next page is drawn before the end, and no card moves.
        const top = `document.querySelector('[data-node-id="alpha:${id(45)}"]').style.top`;
        const before = await evaluate(top);
        await evaluate(scrollTo('900'));
        await until(`${text('wg-window-pos')} === ${JSON.stringify(pos(1, 100))}`, 5000);
        assert.equal(await evaluate(top), before, 'its card keeps its place');

        // To the end and back: what is far away is not drawn.
        await evaluate(scrollTo('1e9'));
        await until(`${text('wg-window-pos')} === ${JSON.stringify(pos(TOTAL - 49, TOTAL))}`, 10000);
        assert.ok((await evaluate(cards)).length <= 51);
        await evaluate(scrollTo('box.scrollTop - 3000'));
        await until(`(${cards})[0] < 'alpha:${id(TOTAL - 50)}'`, 5000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

        // The next visit starts at the start, also with the place that an older version kept.
        await evaluate(`localStorage.setItem('nerv.workshop.window', '320')`);
        await page('Page.reload', {});
        await until(`${text('wg-window-pos')} === ${JSON.stringify(pos(1, 50))}`, 30000);
        assert.equal((await evaluate(cards))[0], `alpha:${id(1)}`);
        assert.equal(await evaluate(`localStorage.getItem('nerv.workshop.window')`), null, 'the old key goes');

        // Down from the last card on screen by keyboard: it is there, and it takes the focus.
        await evaluate(`document.querySelector('[data-node-id="alpha:${id(50)}"]').focus()`);
        await until(`(${cards}).includes('alpha:${id(51)}')`, 5000);

        // A link names a step: the page that holds it is drawn, and it is on screen.
        await signIn(`/workshop?step=alpha:${id(1234)}`);
        const linked = `document.querySelector('.wg-node-box[data-node-id="alpha:${id(1234)}"]')`;
        await until(
          `!!${linked} && (() => { const r = ${linked}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`,
          30000,
        );
        assert.ok((await evaluate(cards)).includes(`alpha:${id(1201)}`) && (await evaluate(cards)).length <= 150);
        await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);

        // The other views: Kanban and List draw a part too, the Tree's rows come 50 at a time.
        for (const view of ['wg-layout-matrix', 'wg-layout-list']) {
          await evaluate(`${q(view)}.querySelector('button').click()`);
          await until(`(${cards}).length > 5 && (${cards}).length <= 150`, 10000);
        }
        const rows = `document.querySelectorAll('.wg-tree-row').length`;
        await evaluate(`${q('wg-view-tree')}.querySelector('button').click()`);
        await until(`${rows} > 0`, 5000);
        await evaluate(`${q('wg-expand-all')}.querySelector('button').click()`);
        await until(`${rows} >= 50 && ${rows} <= 150`, 5000);
        const drawn = await evaluate(rows);
        await evaluate(`[...document.querySelectorAll('.wg-tree-row')].at(-1).scrollIntoView()`);
        await until(`${rows} > ${drawn}`, 5000);

        // B-315: the time to draw, with this many open steps.
        await evaluate(`${q('wg-view-graph')}.querySelector('button').click()`);
        await until(`(${cards}).length >= 50`, 10000);
        const ms = await evaluate(`(async () => {
          const frame = () => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)));
          ${q('wg-layout-treemap')}.querySelector('button').click();
          await frame();
          const from = performance.now();
          ${q('wg-view-graph')}.querySelector('button').click();
          await frame();
          return performance.now() - from;
        })()`);
        console.log(`Graph with ${TOTAL} open steps drawn in ${Math.round(ms)} ms`);
        assert.ok(ms < 1500, `drawn in ${Math.round(ms)} ms`);

        // On a phone too, without a sideways scroll.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await signIn('/workshop');
        // A phone starts on the Tree.
        await until(`!!${q('wg-view-graph')}?.querySelector('button') && ${rows} > 0`, 30000);
        await evaluate(`${q('wg-view-graph')}.querySelector('button').click()`);
        await until(`${text('wg-window-pos')} === ${JSON.stringify(pos(1, 50))}`, 30000);
        assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
        // The view is lower on a phone's page: the reader brings it on screen, then scrolls in it.
        await evaluate(`${q('wg-view')}.scrollIntoView()`);
        await evaluate(scrollTo('9000'));
        await until(`${text('wg-window-pos')} !== ${JSON.stringify(pos(1, 50))}`, 5000);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(() => done(undefined)));
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
}
