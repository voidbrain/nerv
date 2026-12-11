// @ts-check
// F-164-T80 (owner 2026-12-05: colour by "Project, Area or Category"): the treemap's Colour by gains Category: each box
// takes its steps' most common category's colour, and the legend names each category with its icon; the choice is
// kept on this device. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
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

for (const [language, words] of /** @type {const} */ ([
  ['en', { category: 'Category', code: 'Code', check: 'Owner check' }],
  ['it', { category: 'Categoria', code: 'Codice', check: 'Verifica proprietario' }],
])) {
  test(`the treemap colours by category, with a legend of named icons (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-tmcat-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-tmcat-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const step = (id, category) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state: 'available',
      areas: ['core'],
      area: 'core',
      remainingHours: 2,
      category,
      dependsOn: [],
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', 'code'),
        step('alpha:F-001-T02', 'code'),
        step('alpha:F-002-T01', 'owner-check'),
        step('grover:F-010-T01', 'owner-check'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: null, label: 'Alpha' },
        { id: 'grover', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 't'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const select = `document.querySelector('[data-testid="wg-tm-colour"]')`;
    const colours = `[...document.querySelectorAll('[data-testid="wg-head-project"]')].map((h) => [h.dataset.key, h.style.getPropertyValue('--wg-tm-colour')])`;
    const legend = `[...document.querySelectorAll('[data-testid="wg-tm-legend"] li')].map((l) => [l.textContent.trim(), l.querySelector('bx-icon svg[role="img"]')?.getAttribute('aria-label') ?? null])`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="wg-layout-treemap"] button')`, 30000);
        await evaluate(`document.querySelector('[data-testid="wg-layout-treemap"] button').click()`);
        await until(`!!${select}`, 10000);
        assert.equal(
          await evaluate(`${select}.querySelector('option[value="category"]')?.textContent.trim()`),
          words.category,
        );
        await evaluate(
          `(() => { const s = ${select}; s.value = 'category'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`${legend}.length === 2`, 5000);
        // alpha: two code steps and one owner check, so code; Beta: its one owner check.
        const byCat = Object.fromEntries(await evaluate(colours));
        assert.ok(byCat.alpha && byCat.grover && byCat.alpha !== byCat.grover, 'each box its category colour');
        assert.deepEqual(await evaluate(legend), [
          [words.code, words.code],
          [words.check, words.check],
        ]);
        assert.equal(JSON.parse(await evaluate(`localStorage.getItem('nerv.workshop.layout')`)).colour, 'category');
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
  });
}
