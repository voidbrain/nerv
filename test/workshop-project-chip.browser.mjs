// @ts-check
// F-217-T01: the project filter shows in the Workshop's panel head as a chip (bricks bx-filter-chip), "1 of 2
// projects", that opens the same toggles as the search popover: one reposOff, read and written by both. In Chrome
// (run `npm run build` first): a project turned off in the chip leaves the view and shows off in the popover; turned
// on in the popover, the chip reads every project again. English and Italian; axe. Neutral invented data.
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

const AXE = axeRun('[data-testid="li-project-chip"]');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { all: 'All projects', one: '1 of 2 projects', projects: 'Projects' }],
  ['it', { all: 'Tutti i progetti', one: '1 di 2 progetti', projects: 'Progetti' }],
])) {
  test(
    `the panel-head project chip and the search popover share one filter (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-chip-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-chip-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (id, title) => ({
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
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [step('alpha:F-001-T02', 'Paint the shed'), step('beta:F-010-T01', 'Check the shed lights')],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🪴', label: 'Alpha' },
          { id: 'beta', emoji: '🔔', label: 'Beta' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexSearch: () => ({
          state: 'ready',
          hits: [
            {
              ref: 'beta:F-010-T01',
              kind: 'step',
              title: 'Check the shed lights',
              snippet: 'Check the shed lights',
              area: null,
              remainingHours: null,
              state: null,
            },
          ],
          truncated: false,
          skipped: [],
        }),
      });
      const token = 'o'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const card = (id) => `document.querySelector('nerv-work-graph [data-node-id="${id}"]')`;
      const chip = `document.querySelector('[data-testid="li-project-chip"]')`;
      const chipButton = `${chip}?.querySelector('.bx-fc-chip button')`;
      const chipText = `${chipButton}?.textContent.trim()`;
      const chipBeta = `${chip}?.querySelector('bx-button[title="Beta"] button')`;
      const type = (text) =>
        `(() => { const i = document.querySelector('[data-testid="li-search"] input[role="combobox"]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); })()`;
      const popBeta = `[...document.querySelectorAll('[data-testid="li-search"] [role="group"][aria-label="${words.projects}"] button')].find((b) => b.title === 'Beta')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${card('beta:F-010-T01')} && !!${chipButton}`, 30000);

          // The chip sits in the panel head and reads every project while the filter is off.
          assert.equal(await evaluate(`!!${chip}.closest('.view-tabs-wrap')`), true, 'the chip is in the panel head');
          await until(`${chipText} === ${JSON.stringify(words.all)}`, 10000);

          // It opens the toggles; Beta off leaves the view and the chip counts it.
          await evaluate(`${chipButton}.click()`);
          await until(`${chipButton}.getAttribute('aria-expanded') === 'true'`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the chip open');
          await evaluate(`${chipBeta}.click()`);
          await until(`${chipText} === ${JSON.stringify(words.one)} && !${card('beta:F-010-T01')}`, 5000);
          assert.ok(await evaluate(`!!${card('alpha:F-001-T02')}`), 'the other project stays');
          await evaluate(`document.body.click()`);

          // The search popover's toggle shows the same filter, and turning Beta on there resets the chip.
          await evaluate(type('shed'));
          await until(`${popBeta}?.getAttribute('aria-pressed') === 'false'`, 10000);
          await evaluate(`${popBeta}.click()`);
          await until(`${chipText} === ${JSON.stringify(words.all)} && !!${card('beta:F-010-T01')}`, 5000);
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
