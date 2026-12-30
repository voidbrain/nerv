// @ts-check
// F-185-T06: every view shows and filters by queue, in Chrome (run `npm run build` first): a queued step's card and tree
// row carry the runner icon and the queue's name; the Queue filter in the Workshop toolbar leaves one queue's steps (or
// the steps in no queue) in every view; the Kanban rows by queue and by lane; the Timeline's rows by queue; Italian
// words; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser, jsString } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

// The hours line's ⏱ (an image node to axe on Linux, a covering span on macOS), as in the layouts test.
const AXE = axeRun('nerv-live-index-card', { '.wg-node-meta': 'the hours line, measured in the layouts test' });
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'queues: a mark on cards and tree rows, the Queue filter, Kanban rows by queue and lane, Timeline rows',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-queues-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-queues-home-'));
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
        ...measuredSteps(),
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02', { remainingHours: 3 }),
        step('beta:F-010-T01', { lane: 'owner', ownerHours: 1 }),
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
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      queueBatches: () => [batch(1, ['alpha:F-001-T01']), batch(2, ['alpha:F-001-T02'])],
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const click = (sel) => `document.querySelector('${sel}').click()`;
    const pick = (sel, value) =>
      `(() => { const s = document.querySelector('${sel}'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`;
    const cards = `[...document.querySelectorAll('.wg-node[data-node-id]')].map((c) => c.dataset.nodeId).sort().join(' ')`;
    const queueBox = `document.querySelector('[data-testid="wg-filter-queue"] input[role="combobox"]')`;
    const option = (v) =>
      `[...document.querySelectorAll('[role="option"]')].find((o) => o.textContent.trim().startsWith(${jsString(v)}))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(click('[data-testid="li-tab-graph"]'));
        await until(`!!document.querySelector('[data-testid="wg-layout-matrix"] button')`, 30000);
        await evaluate(click('[data-testid="wg-layout-matrix"] button'));
        await until(`document.querySelectorAll('[data-testid="wg-queue"]').length === 2`, 10000);

        // The mark: the runner icon beside the queue's name, on the card and in its name.
        const mark = `document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"] [data-testid="wg-queue"]')`;
        assert.equal(await evaluate(`${mark}.textContent.trim()`), 'Q-02');
        assert.equal(await evaluate(`!!${mark}.querySelector('bx-icon')`), true, 'the runner icon');
        assert.match(
          await evaluate(
            `document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"] .wg-sr:last-child').textContent`,
          ),
          /Q-02/,
        );
        assert.equal(
          await evaluate(
            `!!document.querySelector('.wg-node[data-node-id="beta:F-010-T01"] [data-testid="wg-queue"]')`,
          ),
          false,
        );

        // Kanban rows by queue, then by lane.
        await evaluate(pick('[data-testid="wg-matrix-rows"]', 'queue'));
        await until(`document.querySelectorAll('[data-testid="wg-head-row"]').length === 3`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-head-row"] .wg-head-text')].map((h) => h.textContent.trim()).sort()`,
          ),
          ['In no queue', 'Q-01', 'Q-02'],
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the rows by queue');
        await evaluate(pick('[data-testid="wg-matrix-rows"]', 'lane'));
        await until(`document.querySelectorAll('[data-testid="wg-head-row"]').length === 2`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('[data-testid="wg-head-row"] .wg-head-text')].map((h) => h.textContent.trim()).sort()`,
          ),
          ['agent', 'owner'],
        );

        // The Queue filter: one queue, then the steps in no queue.
        const queuePick = async (v) => {
          await evaluate(
            `(() => { const i = ${queueBox}; i.focus(); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
          );
          await until(`!!${option(v)}`, 5000);
          await evaluate(`${option(v)}.click()`);
        };
        await queuePick('Q-01');
        await until(`${cards} === 'alpha:F-001-T01'`, 10000);
        await queuePick('In no queue');
        await until(`${cards} === 'beta:F-010-T01'`, 10000);
        // Every view: the Timeline draws only what the filter leaves, its rows by queue.
        await queuePick('Q-02');
        await evaluate(click('[data-testid="wg-view-timeline"] button'));
        await until(`!!document.querySelector('[data-testid="tl-rows"] select')`, 10000);
        await evaluate(pick('[data-testid="tl-rows"] select', 'queue'));
        // F-170-T11: the left column shows the step ID (no project slug).
        await until(
          `(document.querySelector('[data-testid="wg-timeline"] bx-gantt')?.textContent ?? '').includes('F-001-T02')`,
          10000,
        );
        const gantt = await evaluate(`document.querySelector('[data-testid="wg-timeline"] bx-gantt').textContent`);
        assert.doesNotMatch(gantt, /F-001-T01|F-010-T01/, 'the filter holds in the Timeline');
        assert.match(gantt, /Q-\d\d/, 'a row per queue');

        // Italian: the filter and the mark in Italian words.
        const it = makeServer(store, token, { webRoot: root, language: 'it', timeZone: 'Europe/Rome' });
        await new Promise((done) => it.listen(0, '127.0.0.1', () => done(undefined)));
        try {
          const itOrigin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (it.address()).port}`;
          const code = await (
            await fetch(itOrigin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          await page('Page.navigate', { url: itOrigin + '/workshop#code=' + code.code });
          await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
          await evaluate(click('[data-testid="li-tab-graph"]'));
          await until(`document.querySelectorAll('[data-testid="wg-queue"]').length === 2`, 30000);
          // The page takes NERV's language from a read of its own, which can end after the cards are drawn.
          await until(`document.documentElement.lang === 'it'`, 10000);
          assert.equal(await evaluate(`${mark}.textContent.trim()`), 'Q-02');
          assert.match(
            await evaluate(`document.querySelector('[data-testid="wg-filter-queue"]').parentElement.textContent`),
            /Coda/,
          );
        } finally {
          await new Promise((done) => {
            it.close(() => done(undefined));
            it.closeAllConnections();
          });
        }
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
