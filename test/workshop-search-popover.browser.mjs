// @ts-check
// F-169-T14: the Workshop search as a popover (bricks bx-search-popover), in Chrome (run `npm run build` first):
// typing lists the results in four rows by kind; a project toggled off leaves the popover and the views alike; each
// kind's result opens on its page (a step and a record in the task panel, an area picked, an idea in its dialog).
// English and Italian; axe. Neutral invented data.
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

const AXE = axeRun('[data-testid="li-search"]');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { rows: ['Records (1)', 'Steps (1)', 'Areas (1)', 'Ideas (1)'], projects: 'Projects', ready: 'Available' }],
  ['it', { rows: ['Record (1)', 'Passi (1)', 'Aree (1)', 'Idee (1)'], projects: 'Progetti', ready: 'Disponibile' }],
])) {
  test(
    `the search popover lists results by kind and opens each on its page (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-popover-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-popover-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, title, extra = {}) => ({
        id,
        repo: id.split(':')[0],
        stepId: id.split(':')[1],
        parent: id.split(':')[1].slice(0, 5),
        kind: 'step',
        title,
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
          step('alpha:F-001-T01', 'Sand the shed', { state: 'done' }),
          step('alpha:F-001-T02', 'Paint the shed'),
          step('beta:F-010-T01', 'Check the shed lights'),
        ],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🪴', label: 'Alpha' },
          { id: 'beta', emoji: '🔔', label: 'Beta' },
        ],
      });
      const area = (repo, title) => ({
        rank: 1,
        ref: `${repo}:core`,
        repo,
        id: 'core',
        title,
        known: true,
        done: 0,
        open: 1,
        hoursLeft: 2,
      });
      const hit = (ref, kind, title, extra = {}) => ({
        ref,
        kind,
        title,
        snippet: title,
        area: null,
        remainingHours: null,
        state: null,
        ...extra,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({
          state: 'ready',
          problems: [],
          areas: [area('alpha', 'Garden core'), area('beta', 'Hall wiring')],
        }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
        liveIndexSearch: () => ({
          state: 'ready',
          hits: [
            hit('alpha:F-001', 'record', 'Invented shed record'),
            hit('beta:F-010-T01', 'step', 'Check the shed lights', { state: 'ready', remainingHours: 2 }),
            hit('alpha:core', 'area', 'Garden core'),
            hit('alpha:ideas/shed-plan.md', 'idea', 'Invented shed plan', { records: [] }),
          ],
          truncated: false,
          skipped: [],
        }),
        workshopDoc: () => ({ state: 'ready', html: '<h1>Invented shed plan</h1><p>A shed with a green roof.</p>' }),
      });
      const token = 'o'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const card = (id) => `document.querySelector('nerv-work-graph [data-node-id="${id}"]')`;
      const type = (text) =>
        `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
      const option = (text) =>
        `[...document.querySelectorAll('[data-testid="li-search"] [role="option"]')].find((o) => o.textContent.includes(${JSON.stringify(text)}))`;
      const rows = `[...document.querySelectorAll('[data-testid="li-search"] .bx-listbox-group-heading')].map((h) => h.textContent.trim())`;
      const beta = `[...document.querySelectorAll('[data-testid="li-search"] [role="group"][aria-label="${words.projects}"] button')].find((b) => b.title === 'Beta')`;
      const panelTitle = `document.querySelector('#wg-panel-title')?.textContent.trim()`;
      const areasText = `document.querySelector('nerv-areas-panel').textContent`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${card('beta:F-010-T01')} && /Hall wiring/.test(${areasText})`, 30000);

          // Typing opens the popover: one row per kind, each with its count.
          await evaluate(type('shed'));
          await until(`${rows}.length === 4`, 10000);
          assert.deepEqual(await evaluate(rows), words.rows);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the popover open');
          // The step is Bricks' step card, a row that is no button, with its state in words and its hours; the record,
          // the area and the idea stay text.
          const cards = `[...document.querySelectorAll('[data-testid="li-search"] [role="option"] bx-step-card')]`;
          assert.equal(await evaluate(`${cards}.length`), 1);
          const row = await evaluate(`${cards}[0].textContent.replace(/\\s+/g, ' ')`);
          for (const part of ['Beta', 'beta:F-010-T01', 'Check the shed lights', words.ready, '2 h'])
            assert.ok(row.includes(part), `${part} in ${row}`);
          assert.equal(await evaluate(`${cards}[0].querySelector('mark')?.textContent`), 'shed');
          assert.equal(await evaluate(`!!${cards}[0].querySelector('button')`), false);

          // A project toggled off leaves the popover and the views; on again, it comes back.
          await evaluate(`${beta}.click()`);
          await until(`${beta}.getAttribute('aria-pressed') === 'false'`, 5000);
          await until(
            `!${option('beta:F-010-T01')} && !${card('beta:F-010-T01')} && !/Hall wiring/.test(${areasText})`,
            5000,
          );
          await evaluate(`${beta}.click()`);
          await until(`!!${option('beta:F-010-T01')} && !!${card('beta:F-010-T01')}`, 5000);

          // A step opens in the task panel.
          await evaluate(`${option('beta:F-010-T01')}.click()`);
          await until(`${panelTitle} === 'Check the shed lights'`, 10000);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

          // A record opens its open step in the task panel.
          await evaluate(type('shed'));
          await until(`!!${option('Invented shed record')}`, 10000);
          await evaluate(`${option('Invented shed record')}.click()`);
          await until(`${panelTitle} === 'Paint the shed'`, 10000);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

          // An area is picked alone: the other project's step leaves the view.
          await evaluate(type('shed'));
          await until(`!!${option('Garden core')}`, 10000);
          await evaluate(`${option('Garden core')}.click()`);
          await until(`!${card('beta:F-010-T01')} && !!${card('alpha:F-001-T02')}`, 5000);

          // An idea opens in its dialog.
          await evaluate(type('shed'));
          await until(`!!${option('Invented shed plan')}`, 10000);
          await evaluate(`${option('Invented shed plan')}.click()`);
          await until(
            `/green roof/.test(document.querySelector('[data-testid="li-search-idea"]')?.textContent ?? '')`,
            10000,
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
    },
  );
}
