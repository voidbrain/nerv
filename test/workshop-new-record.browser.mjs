// @ts-check
// F-169-T07: when a Workshop search finds nothing, the box offers New record with the query as its title, in Chrome
// (run `npm run build` first): the owner picks the project, the proposal is checked against that project's origin,
// and the record goes as one PR behind the owner's card; a refusal is said in words. Italian and English; axe clean;
// phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser, closeSearch } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { offer: 'New record', waiting: /Waiting on your approval/, refused: /Not proposed: beta keeps no record/ }],
  [
    'it',
    { offer: 'Nuovo record', waiting: /In attesa della tua approvazione/, refused: /Non proposto: beta keeps no/ },
  ],
])) {
  test(
    `a search that finds nothing offers a new record behind the owner's card (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-new-record-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-new-record-home-'));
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
            title: 'Paint the fence',
            state: 'available',
            areas: ['core'],
            area: 'core',
            remainingHours: 2,
            dependsOn: [],
            source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
          },
        ],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🪴', label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const proposed = [];
      const acted = [];
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexSearch: () => ({ state: 'ready', hits: [], truncated: false, skipped: [] }),
        proposeNewRecord: (input) => {
          proposed.push(input);
          return input.repo === 'alpha'
            ? { ok: true, id: 'F-002', title: `docs(F-002): new record from the NERV Workshop: ${input.title}` }
            : { ok: false, message: `${input.repo} keeps no record sources (workItems in .harness.json)` };
        },
        act: (action) => {
          acted.push(action);
          return { outcome: 'approval', approvalId: 'a1', pattern: 'orange' };
        },
      });
      const token = 'w'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const q = (id) => `document.querySelector('[data-testid="${id}"]')`;
      const type = (sel, text) =>
        `(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
      const pick = (repo) =>
        `(() => { const s = document.querySelector('#li-new-record-repo'); s.value = ${JSON.stringify(repo)}; s.dispatchEvent(new Event('change')); })()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('nerv-work-graph [data-node-id="alpha:F-001-T01"]')`, 30000);
          await evaluate(type('[data-testid="li-search"] input[role="combobox"]', 'Water the roses'));
          await until(`!!${q('li-new-record')}`, 10000);
          assert.equal(await evaluate(`${q('li-new-record')}.textContent.trim()`), words.offer);
          await evaluate(`${q('li-new-record')}.querySelector('button').click()`);
          await until(`!!document.querySelector('#li-new-record-repo')`, 5000);
          assert.equal(await evaluate(`document.querySelector('#li-new-record-title').value`), 'Water the roses');
          assert.deepEqual(
            await evaluate(`[...document.querySelector('#li-new-record-repo').options].map((o) => o.value)`),
            ['', 'alpha', 'beta'],
            'the owner picks the project; none is picked for them',
          );
          await evaluate(AXE_SOURCE);
          await closeSearch(evaluate, until);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the form open');

          // A refusal is said in words and asks for no card.
          await evaluate(pick('beta'));
          await evaluate(`${q('li-new-record-send')}.querySelector('button').click()`);
          await until(`${words.refused}.test(${q('li-new-record-state')}.textContent)`, 10000);
          assert.equal(acted.length, 0);

          // The picked project and the title go to the owner's card; nothing is written without it.
          await evaluate(pick('alpha'));
          await evaluate(type('#li-new-record-title', 'Water the roses at dawn'));
          await evaluate(`${q('li-new-record-send')}.querySelector('button').click()`);
          await until(`${words.waiting}.test(${q('li-new-record-state')}.textContent)`, 10000);
          assert.deepEqual(proposed.at(-1), { repo: 'alpha', title: 'Water the roses at dawn' });
          assert.deepEqual(
            acted.map((a) => [a.tool, a.args, a.request]),
            [
              [
                'solution.new_record_pr',
                { repo: 'alpha', title: 'Water the roses at dawn' },
                'docs(F-002): new record from the NERV Workshop: Water the roses at dawn',
              ],
            ],
          );
          await closeSearch(evaluate, until);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe after sending');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          await closeSearch(evaluate, until);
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
}
