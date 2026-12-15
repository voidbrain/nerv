// @ts-check
// F-198-T03: grouping by macro-area in Chrome (run `npm run build` first): Kanban rows by macro-area, the Treemap and the
// Tree grouped by macro-area through a Group by choice beside project; each macro-area named in full; Italian and
// English; axe clean. Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card', { '.wg-node-meta': 'the hours line, measured in the layouts test' });
const NO_FINDINGS = { violations: [], undecided: [] };

test('macro-areas: Kanban rows, the Treemap and the Tree group by macro-area', { timeout: 240000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-macro-group-web-'));
  const home = mkdtempSync(join(tmpdir(), 'nerv-macro-group-home-'));
  cpSync(resolve('dist/web/browser'), root, { recursive: true });
  const step = (id, extra = {}) => ({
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
    dependsOn: [],
    ...extra,
  });
  const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
    version: 1,
    nodes: [
      step('alpha:F-001-T01', { macroArea: 'ui-bricks' }),
      step('alpha:F-001-T02', { macroArea: 'index-planning' }),
      step('beta:F-010-T01'),
    ],
    edges: [],
    repos: [
      { id: 'alpha', emoji: '🚦', label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
    ],
  });
  const store = new Store(':memory:', undefined, { home });
  Object.assign(store, {
    liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
  });
  const token = 'g'.repeat(32);
  const click = (sel) => `document.querySelector('${sel}').click()`;
  const choose = (sel, value) =>
    `(() => { const s = document.querySelector('${sel}'); s.value = '${value}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`;
  const texts = (sel) =>
    `[...document.querySelectorAll('${sel}')].map((e) => (e.getAttribute('aria-label') || e.textContent).trim()).sort().join(' | ')`;
  const run = async (language, words) => {
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]')`, 30000);
        const expected = [words.ui, words.index, words.unmapped].sort().join(' | ');

        // Kanban: rows by macro-area, each named in full.
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`!!document.querySelector('[data-testid="wg-matrix-rows"]')`, 10000);
        assert.ok(
          String(await evaluate(`document.querySelector('[data-testid="wg-matrix-rows"]').textContent`)).includes(
            words.macro,
          ),
        );
        await evaluate(choose('[data-testid="wg-matrix-rows"]', 'macro'));
        await until(`${texts('[data-testid="wg-head-row"] .wg-head-text')} === ${JSON.stringify(expected)}`, 10000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe, Kanban (${language})`);

        // Treemap: Group by macro-area, its boxes the macro-areas; opening one shows its projects.
        await evaluate(click('[data-testid="wg-layout-treemap"] button'));
        await until(`!!document.querySelector('[data-testid="wg-group-by"]')`, 10000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="wg-group-by"]').parentElement.textContent`),
          new RegExp(words.groupBy),
        );
        await evaluate(choose('[data-testid="wg-group-by"]', 'macro'));
        await until(`${texts('[data-testid="wg-head-macro"]')} === ${JSON.stringify(expected)}`, 10000);
        await evaluate(click('[data-testid="wg-head-macro"][data-key="ui-bricks"]'));
        await until(`${texts('[data-testid="wg-head-project"]')} === 'Alpha'`, 10000);
        assert.match(String(await evaluate(texts('[data-testid="wg-tm-crumb"]'))), new RegExp(words.ui));
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe, Treemap (${language})`);

        // Tree: the same choice, kept; its first rows are the macro-areas.
        await evaluate(click('[data-testid="wg-view-tree"] button'));
        await until(`!!document.querySelector('[data-testid="wg-tree-group"]')`, 10000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="wg-group-by"]').value`), 'macro');
        await until(
          `[...document.querySelectorAll('[data-testid="wg-tree-group"]')].map((b) => b.textContent.split(' · ')[0].trim()).sort().join(' | ') === ${JSON.stringify(expected)}`,
          10000,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe, Tree (${language})`);
        // Back to project for the next language.
        await evaluate(choose('[data-testid="wg-group-by"]', 'project'));
        await until(
          `[...document.querySelectorAll('[data-testid="wg-tree-group"]')].some((b) => b.textContent.includes('Alpha'))`,
          10000,
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
    }
  };
  try {
    await run('en', {
      ui: 'UI & Bricks',
      index: 'Index, Planning & Harness',
      unmapped: 'Unmapped',
      macro: 'Macro-area',
      groupBy: 'Group by',
    });
    await run('it', {
      ui: 'UI & Bricks',
      index: 'Indice, Pianificazione & Harness',
      unmapped: 'Senza macro-area',
      macro: 'Macroarea',
      groupBy: 'Raggruppa per',
    });
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
