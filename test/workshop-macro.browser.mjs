// @ts-check
// F-198-T01: the macro-area in the Workshop, in Chrome (run `npm run build` first): a Macro-area filter beside Lane, Goal
// and Queue leaves one macro-area's steps in every view; each card and Tree row carries a short macro-area tag, its
// full name as the tooltip and in the card's name; Italian words; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser, jsString } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// The hours line's ⏱ (an image node to axe on Linux, a covering span on macOS), as in the layouts test.
const AXE = axeRun('nerv-live-index-card', { '.wg-node-meta': 'the hours line, measured in the layouts test' });
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'macro-areas: a filter in the toolbar and a short tag on every card and Tree row',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-macro-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-macro-home-'));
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
    const token = 'm'.repeat(32);
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const cards = `[...document.querySelectorAll('.wg-node[data-node-id]')].map((c) => c.dataset.nodeId).sort().join(' ')`;
    const box = `document.querySelector('[data-testid="wg-filter-macro"] input[role="combobox"]')`;
    const option = (v) =>
      `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.trim().startsWith(${jsString(v)}))`;
    const tag = (id) => `document.querySelector('.wg-node[data-node-id="${id}"] [data-testid="wg-macro"]')`;
    const run = async (language, words) => {
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`!!document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]')`, 30000);

          // The tag: short on the card, the full name as its tooltip and in the card's name; none without a macro-area.
          await until(`!!${tag('alpha:F-001-T01')}`, 10000);
          assert.equal(await evaluate(`${tag('alpha:F-001-T01')}.textContent.trim()`), words.short);
          assert.equal(await evaluate(`${tag('alpha:F-001-T01')}.title`), words.full);
          assert.ok(
            String(
              await evaluate(
                `document.querySelector('.wg-node[data-node-id="alpha:F-001-T01"] .wg-sr:last-child').textContent`,
              ),
            ).includes(words.full),
          );
          assert.equal(await evaluate(`!!${tag('beta:F-010-T01')}`), false);
          // The Tree rows carry it too.
          await evaluate(click('[data-testid="wg-view-tree"] button'));
          // F-197-T01: the Tree is folded by default; its rows open down to the steps.
          await until(
            `(() => { document.querySelector('.wg-tree-group[aria-expanded="false"]')?.click(); return !!document.querySelector('.wg-tree [data-testid="wg-macro"]'); })()`,
            10000,
          );
          await evaluate(click('[data-testid="wg-view-graph"] button'));

          // The filter, named beside its value, leaves one macro-area's steps.
          assert.match(
            await evaluate(`document.querySelector('[data-testid="wg-filter-macro"]').parentElement.textContent`),
            new RegExp(words.filter),
          );
          await evaluate(
            `(() => { const i = ${box}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
          );
          await until(`!!${option(words.full)}`, 5000);
          await evaluate(`${option(words.full)}.click()`);
          await until(`${cards} === 'alpha:F-001-T01'`, 10000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe (${language})`);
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
      await run('en', { short: 'UI', full: 'UI & Bricks', filter: 'Macro-area' });
      await run('it', { short: 'UI', full: 'UI & Bricks', filter: 'Macroarea' });
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  },
);
