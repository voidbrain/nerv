// @ts-check
// F-164-T83 (owner 2026-12-06: "your turn. they went cards but dont need to occupy all the row. 3 or 4 per row?"):
// Your turn's steps are cards about 300 px wide in a grid, most urgent first row by row: 4 per row at 1440 px with the
// side column hidden, 3 with it open, 1 on the phone with no sideways scroll; the hours stay on a card's first line.
// In Chrome (run `npm run build` first); axe clean. Neutral invented data.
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

test(
  'Your turn: cards, 4 per row at 1440 px, 3 with the side column, 1 on the phone',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-turn-cards-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-turn-cards-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (n) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      // B-296-T02: one title long enough to wrap past two lines.
      title:
        n === 2
          ? 'Invented owner check number 2 with a title long enough to wrap over more than two lines of a card'
          : `Invented owner check number ${n}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      ownerKind: 'procedure',
      ownerHours: 1,
      slack: n,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(step),
      edges: [],
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const rows = `[...document.querySelectorAll('[data-testid="wg-turn-now-list"] [data-testid="wg-list-row"]')]`;
    // How many cards share the first card's top, and their order row by row.
    const perRow = `(() => { const r = ${rows}; const top = r[0].getBoundingClientRect().top; return r.filter((x) => Math.abs(x.getBoundingClientRect().top - top) < 2).length; })()`;
    const order = `(() => ${rows}.map((r) => [Math.round(r.getBoundingClientRect().top), Math.round(r.getBoundingClientRect().left), r.querySelector('.wg-node-id').textContent.trim()]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]))()`;
    const hoursFirstLine = `${rows}.every((r) => Math.abs(r.querySelector('.wg-node-meta').getBoundingClientRect().top - r.querySelector('.wg-node-id').getBoundingClientRect().top) < 8)`;
    const size = (width) =>
      /** @type {const} */ ([
        'Emulation.setDeviceMetricsOverride',
        { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 },
      ]);
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page(...size(1440));
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-todo"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
        await until(`${rows}.length === 9`, 10000);
        // The side column open: 3 per row.
        assert.equal(await evaluate(perRow), 3, 'side column open');
        assert.deepEqual(
          await evaluate(order),
          [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `F-001-T0${n}`),
          'most urgent first, row by row',
        );
        assert.equal(await evaluate(hoursFirstLine), true, 'hours on the first line');
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
        // Hidden: 4 per row.
        await evaluate(`document.querySelector('[data-testid="wg-side-toggle"]').click()`);
        await until(`${perRow} === 4`, 5000);
        // B-296-T02: the cards of a row share one height; a title clamps at two lines, its whole text in the tooltip.
        const oneHeight = `(() => { const h = ${rows}.slice(0, 4).map((r) => Math.round(r.getBoundingClientRect().height)); return Math.max(...h) - Math.min(...h); })()`;
        assert.equal(await evaluate(oneHeight), 0, 'one height per row');
        // B-645: the session's line under a card is longer on some days, and takes one line more there.
        const session = `[...document.querySelectorAll('[data-testid="wg-turn-now-list"] [data-testid="wg-turn-session"]')]`;
        assert.equal(
          await evaluate(
            `(() => { const s = ${session}; s[0].firstElementChild.textContent = 'invented words '.repeat(8); s[1].firstElementChild.textContent = 'one'; return s[0].getBoundingClientRect().height > s[1].getBoundingClientRect().height; })()`,
          ),
          true,
          'one session line is taller',
        );
        assert.equal(await evaluate(oneHeight), 0, 'one height per row, also over a longer session line');
        assert.deepEqual(
          await evaluate(
            `(() => { const t = ${rows}[1].querySelector('.wg-node-title'); const s = getComputedStyle(t); return [t.title, Math.round(t.getBoundingClientRect().height) <= Math.ceil(2 * parseFloat(s.lineHeight)) + 1]; })()`,
          ),
          ['Invented owner check number 2 with a title long enough to wrap over more than two lines of a card', true],
        );
        // The phone: one per row, no sideways scroll.
        await page(...size(390));
        await until(`innerWidth === 390 && ${perRow} === 1`, 10000);
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, 'no sideways scroll');
        assert.equal(await evaluate(hoursFirstLine), true, 'hours on the first line on the phone');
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
