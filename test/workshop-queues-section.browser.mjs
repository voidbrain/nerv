// @ts-check
// F-164-T81: the side column's Queues section, in Chrome (run `npm run build` first): it lists Queue 1, Queue 2,
// Parked and Not ranked with their open step counts; a click filters the views to them (the Queue filter shows the
// pick), a second click shows all; folded by default, kept on this device; Italian and English; axe clean; phone width.
// Neutral invented data.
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

const AXE = axeRun('nerv-queues-panel');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { queues: 'Queues', rows: ['Queue 1|2 steps', 'Queue 2|1 step', 'Parked|1 step', 'Not ranked|1 step'] }],
  [
    'it',
    { queues: 'Code', rows: ['Coda 1|2 passi', 'Coda 2|1 passo', 'Parcheggiati|1 passo', 'Non in ordine|1 passo'] },
  ],
])) {
  test(`the Queues section counts and filters (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-queues-section-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-queues-section-home-'));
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
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02'),
        step('alpha:F-002-T01'),
        step('alpha:F-003-T01'),
        step('beta:F-010-T01'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    const batch = (queue, ids) => ({
      queue,
      batch: 1,
      frozen: '2026-12-11T00:00:00.000Z',
      steps: ids.map((s) => ({ step: s, state: 'open', pr: null, note: null, updated: null })),
    });
    const ref = (r) => ({ ref: r, note: '' });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      queueBatches: () => [batch(1, ['alpha:F-001-T01', 'alpha:F-001-T02']), batch(2, ['alpha:F-002-T01'])],
      // beta:F-010 is no item of the order: not ranked.
      liveIndexOrder: () => ({
        state: 'ready',
        base: 'c'.repeat(64),
        refs: [ref('alpha:F-001'), ref('alpha:F-002'), ref('alpha:F-003')],
      }),
      liveIndexPositions: () => ({
        state: 'ready',
        positions: { now: [], areas: {}, queues: [], parked: ['alpha:F-003-T01'] },
        positionsBase: 'a'.repeat(64),
        areaOrder: ['alpha:core'],
        areasBase: 'b'.repeat(64),
      }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const section = `document.querySelector('[data-testid="wg-sec-queues"]')`;
    const rows = `[...document.querySelectorAll('[data-testid="wg-queues-row"]')].map((r) => r.querySelector('.label').textContent.trim() + '|' + r.querySelector('.detail').textContent.trim())`;
    const row = (v) => `document.querySelector('[data-testid="wg-queues-row"][data-queue="${v}"] button')`;
    const cards = `[...document.querySelectorAll('.wg-node[data-node-id]')].map((c) => c.dataset.nodeId).sort().join(' ')`;
    const queueBox = `document.querySelector('[data-testid="wg-filter-queue"] input[role="combobox"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!${section}`, 30000);
        await until(`${section}.textContent.includes(${JSON.stringify(words.queues)})`, 10000);
        // Between Done and Areas (docs/decisions/workshop-v2.md, "Side column sections").
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-done"], [data-testid="wg-sec-queues"], [data-testid="wg-sec-areas"]')].map((e) => e.dataset.testid)`,
          ),
          ['wg-done', 'wg-sec-queues', 'wg-sec-areas'],
        );
        // Folded by default, so the side column still fits.
        assert.equal(await evaluate(`${section}.querySelector('details').open`), false, 'folded by default');
        // Review of F-164-T81: the toolbar's Parked pick reads the positions too, with the section folded.
        await until(`${cards}.split(' ').length === 5`, 10000);
        await evaluate(
          `(() => { const i = ${queueBox}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        const parkedOption = `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.trim().startsWith(${JSON.stringify(words.rows[2].split('|')[0])}))`;
        await until(`!!${parkedOption}`, 5000);
        await evaluate(`${parkedOption}.click()`);
        await until(`${cards} === 'alpha:F-003-T01'`, 10000);
        await evaluate(
          `(() => { const i = ${queueBox}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        const allOption = `[...document.querySelectorAll('[role="option"]')][0]`;
        await until(`!!${allOption}`, 5000);
        await evaluate(`${allOption}.click()`);
        await evaluate(`${section}.querySelector('summary').click()`);
        await until(`JSON.stringify(${rows}) === ${JSON.stringify(JSON.stringify(words.rows))}`, 10000);

        await until(`${cards}.split(' ').length === 5`, 10000);
        for (const [pick, shown] of [
          ['1', 'alpha:F-001-T01 alpha:F-001-T02'],
          ['parked', 'alpha:F-003-T01'],
          ['unranked', 'beta:F-010-T01'],
        ]) {
          await evaluate(`${row(pick)}.click()`);
          await until(`${cards} === ${JSON.stringify(shown)}`, 10000);
          assert.equal(await evaluate(`${row(pick)}.getAttribute('aria-pressed')`), 'true', `${pick} reads picked`);
          assert.notEqual(await evaluate(`${queueBox}.value`), '', 'the Queue filter shows the pick');
        }
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Queues section');
        // A second click shows all again.
        await evaluate(`${row('unranked')}.click()`);
        await until(`${cards}.split(' ').length === 5`, 10000);
        assert.equal(await evaluate(`${row('unranked')}.getAttribute('aria-pressed')`), 'false');

        // Kept on this device: open after a reload.
        await page('Page.reload', {});
        await until(`!!${section}`, 30000);
        assert.equal(await evaluate(`${section}.querySelector('details').open`), true, 'kept open');

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= window.innerWidth + 1`, 10000);
        await evaluate(AXE_SOURCE);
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
  });
}
