// @ts-check
// F-164-T49: the counter line in the Workshop toolbar follows a filter, an area pick and a selection, in Italian and
// English. B-227: in the dark theme the counters are muted text on the page, never light boxes, and "shown" appears only
// when it differs from the total. In Chrome (run `npm run build` first). Neutral invented data.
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
  en: {
    all: '3 steps · 6 h',
    verify: '1 to verify',
    shown: 'shown 3 · 6 h',
    area: 'shown 2 · 3 h',
    sel: 'selected 1 · 2 h',
  },
  it: {
    all: '3 passi · 6 h',
    verify: '1 da verificare',
    shown: 'visibili 3 · 6 h',
    area: 'visibili 2 · 3 h',
    sel: 'selezionati 1 · 2 h',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the counter line follows the filter, the area pick and the selection (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-counts-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-counts-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, area, hours, status = 'planned') => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status,
        state: 'available',
        areas: [area],
        area,
        remainingHours: hours,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [node(1, 'core', 1), node(2, 'core', 2), node(3, 'docs', 3), node(4, 'docs', 4, 'implemented')],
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
        open: 2,
        hoursLeft: 3,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [area(1, 'core'), area(2, 'docs')] }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const line = `document.querySelector('[data-testid="wg-counts"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`;
      const w = WORDS[language];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`(${line}).includes(${JSON.stringify(w.all)})`, 30000);
          const verifyCount = async () => (await evaluate(line)).split(w.verify).length - 1;
          // B-227 (requirement changed: "shown" repeated the total): with no filter only the total shows.
          assert.equal(await verifyCount(), 1, 'to verify apart, in the total');
          assert.ok(!(await evaluate(line)).includes(w.shown), 'no "shown" while it equals the total');
          // B-227: in the dark theme (the default) no counter is drawn lighter than the page behind it.
          const lighter = await evaluate(`(() => {
            const lum = (c) => {
              const m = c.match(/[\\d.]+/g);
              if (!m || (m.length > 3 && Number(m[3]) === 0)) return null;
              return 0.2126 * Number(m[0]) + 0.7152 * Number(m[1]) + 0.0722 * Number(m[2]);
            };
            const counts = document.querySelector('[data-testid="wg-counts"]');
            let page = null;
            for (let a = counts.parentElement; a && page === null; a = a.parentElement)
              page = lum(getComputedStyle(a).backgroundColor);
            if (page === null) page = lum(getComputedStyle(document.body).backgroundColor) ?? 0;
            return [counts, ...counts.querySelectorAll('*')]
              .map((e) => lum(getComputedStyle(e).backgroundColor))
              .filter((l) => l !== null && l > page + 8).length;
          })()`);
          assert.equal(lighter, 0, 'no counter is a light box on the dark page');

          // A filter: hiding the steps to verify leaves the open work as it was, now shown apart from the total.
          await evaluate(`document.querySelector('[data-testid="wg-hide-verify"] button').click()`);
          await until(`(${line}).includes(${JSON.stringify(w.shown)})`, 5000);
          assert.equal(await verifyCount(), 1, 'to verify only in the total');

          // An area pick: only that area's steps are shown (F-164-T39: a click hides the others).
          await evaluate(`document.querySelector('bx-button.area[data-area="alpha:core"] button').click()`);
          await until(`(${line}).includes(${JSON.stringify(w.area)})`, 5000);
          assert.ok((await evaluate(line)).includes(w.all), 'the total stays');

          // A selection: the open step.
          await evaluate(`document.querySelector('.wg-node-box[data-node-id="alpha:F-001-T02"]').click()`);
          await until(`(${line}).includes(${JSON.stringify(w.sel)})`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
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
