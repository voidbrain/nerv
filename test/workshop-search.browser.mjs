// @ts-check
// F-169-T01: the search box of Work across projects, in Chrome (run `npm run build` first): typing asks the live
// index's search; results name repo:ID, kind and title; a record opens its first open step in the task panel, a step
// itself; a result with no card says so. Axe clean; phone width. Neutral invented data.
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

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'the Workshop search finds work in every project and opens it in the task panel',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-search-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-search-home-'));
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
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01', { state: 'done', title: 'Sand the shed' }),
        step('alpha:F-001-T02', { title: 'Paint the shed' }),
        step('beta:F-010-T01', { title: 'Check the hall lights' }),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: null, label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const asked = [];
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      // The graph answers late, so a result can be clicked before the Workshop has its cards (review of #1048).
      liveIndexGraph: async () => {
        await new Promise((done) => setTimeout(done, 4000));
        return { state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph };
      },
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      liveIndexSearch: (q) => {
        asked.push(q);
        return {
          state: 'ready',
          hits: [
            { ref: 'alpha:F-001', kind: 'record', title: 'Invented shed record', snippet: 'paint the shed' },
            { ref: 'gamma:B-004-T01', kind: 'step', title: 'Invented gamma step', snippet: 'paint the gate' },
          ],
          truncated: true,
          skipped: ['delta'],
        };
      },
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const hits = `[...document.querySelectorAll('[data-testid="li-search-hit"]')]`;
    const type = (text) =>
      `(() => { const i = document.querySelector('#li-search-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('#li-search-input')`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('label[for="li-search-input"]').textContent.trim()`),
          'Search across projects',
        );

        // One character asks nothing; two ask once, after the pause.
        await evaluate(type('p'));
        await evaluate(type('paint'));
        await until(`${hits}.length === 2`, 10000);
        assert.deepEqual(asked, ['paint']);
        // A result clicked while the graph is still loading opens once the cards are there; no "not in the graph".
        assert.equal(
          await evaluate(`!!document.querySelector('nerv-work-graph')`),
          false,
          'the graph is still loading',
        );
        await evaluate(`${hits}[0].click()`);
        await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Paint the shed'`, 15000);
        assert.doesNotMatch(await evaluate(`document.body.textContent`), /is not in the Workshop graph/);
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
        const first = await evaluate(`${hits}[0].textContent.replace(/\\s+/g, ' ').trim()`);
        for (const part of ['alpha:F-001', 'Record', 'Invented shed record', 'paint the shed'])
          assert.ok(first.includes(part), `${part} in "${first}"`);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="li-search"]').textContent`),
          /more results[\s\S]*Not searched: delta/,
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with results');

        // A record opens its first open step (not the done one) in the task panel.
        await evaluate(`${hits}[0].click()`);
        await until(`document.querySelector('#wg-panel-title')?.textContent.trim() === 'Paint the shed'`, 10000);
        await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

        // A result with no card in the graph says so.
        await evaluate(`${hits}[1].click()`);
        await until(`/gamma:B-004-T01 is not in the Workshop graph/.test(document.body.textContent)`, 10000);

        // Phone width: the box and results fit.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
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
