// @ts-check
// F-164-T81 and F-164-T63, in Chrome (run `npm run build` first): the side column's Queues section lists each queue,
// Parked and Not ranked with their step counts, and a click filters the steps view to one of them through the one
// Queue filter; Generate queue N fills a new queue from the order as a draft "not yet committed", each choice saying
// why. Italian and English; axe clean; no sideways scroll at phone width. Neutral invented data. With NERV_SHOTS set
// to a folder, it saves a screenshot per language, width and colour mode there (for the PR).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser, jsString } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-live-index-card', { '.wg-node-meta': 'the hours line, measured in the layouts test' });
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      section: 'Queues',
      rows: ['Queue 1 1', 'Queue 2 1', 'Parked 1', 'Not ranked 3'],
      generate: 'Generate queue 3',
      taken: 'different repository',
      skipped: "same repository as queue 1's alpha:F-001-T01",
      draft: 'not yet committed',
    },
  ],
  [
    'it',
    {
      section: 'Code',
      rows: ['Coda 1 1', 'Coda 2 1', 'Parcheggiati 1', 'Non in ordine 3'],
      generate: 'Genera la coda 3',
      taken: 'altro repository',
      skipped: 'stesso repository della coda 1 (alpha:F-001-T01)',
      draft: 'non ancora confermata',
    },
  ],
])) {
  test(`the Queues section counts, filters and generates a queue (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-qside-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-qside-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    let placement = 0;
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
      placement: ++placement,
      dependsOn: [],
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01'),
        step('beta:F-002-T01'),
        step('alpha:F-001-T02'),
        step('alpha:F-001-T03'),
        step('gamma:F-003-T01'),
        step('gamma:F-003-T02'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
        { id: 'gamma', emoji: null, label: 'Gamma' },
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
      queueBatches: () => [batch(1, ['alpha:F-001-T01']), batch(2, ['beta:F-002-T01'])],
      liveIndexPositions: () => ({
        state: 'ready',
        positions: {
          now: [],
          areas: {},
          queues: [['alpha:F-001-T01'], ['beta:F-002-T01']],
          parked: ['alpha:F-001-T03'],
        },
        positionsBase: 'a'.repeat(64),
        areaOrder: [],
        areasBase: 'b'.repeat(64),
      }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const sec = `document.querySelector('[data-testid="wg-sec-queues"] details')`;
    const rows = `[...document.querySelectorAll('[data-testid="wg-queue-row"]')]`;
    const rowText = `${rows}.map((r) => r.textContent.replace(/\\s+/g, ' ').trim())`;
    const cards = `[...document.querySelectorAll('.wg-node[data-node-id]')].map((c) => c.dataset.nodeId).sort().join(' ')`;
    const draft = `fetch('/api/live-index/positions/draft', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((d) => d.draft?.request.positions ?? null)`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!${sec}`, 30000);

        // Folded by default, under its name; open, it says what it lists and counts each queue, Parked and Not ranked.
        assert.equal(await evaluate(`${sec}.open`), false, 'Queues starts folded');
        assert.equal(await evaluate(`${sec}.querySelector('summary').textContent.trim()`), words.section);
        await evaluate(`${sec}.querySelector('summary').click()`);
        await until(`${rows}.length === 4 && ${rowText}.at(-1).endsWith('3')`, 10000);
        assert.ok(
          (await evaluate(`${sec}.querySelector('.what').textContent.trim().length`)) > 10,
          'says what it lists',
        );
        assert.deepEqual(await evaluate(rowText), words.rows);

        // A click filters the steps view through the one Queue filter; again shows every step.
        await until(`${cards}.split(' ').length === 6`, 10000);
        await evaluate(`${rows}[2].querySelector("button").click()`);
        await until(`${cards} === 'alpha:F-001-T03'`, 10000);
        assert.equal(await evaluate(`${rows}[2].getAttribute('aria-pressed')`), 'true');
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-filter-queue"] input[role="combobox"]').value`),
          words.rows[2].replace(/ \d+$/, ''),
          'the toolbar Queue filter shows the same pick',
        );
        await evaluate(`${rows}[3].querySelector("button").click()`);
        await until(`${cards} === 'alpha:F-001-T02 gamma:F-003-T01 gamma:F-003-T02'`, 10000);
        await evaluate(`${rows}[3].querySelector("button").click()`);
        await until(`${cards}.split(' ').length === 6`, 10000);

        // Generate queue 3: a draft, not yet committed, each choice in words.
        const gen = `document.querySelector('[data-testid="wg-queue-generate"]')`;
        assert.equal(await evaluate(`${gen}.textContent.trim()`), words.generate);
        await evaluate(`${gen}.querySelector("button").click()`);
        await until(`!!document.querySelector('[data-testid="wg-queue-notes"]')`, 10000);
        const notes = await evaluate(`document.querySelector('[data-testid="wg-queue-notes"]').textContent`);
        assert.ok(notes.includes(words.taken), notes);
        assert.ok(notes.includes(words.skipped), notes);
        await until(`(${draft}).then((p) => p?.queues?.length === 3)`, 10000);
        assert.deepEqual((await evaluate(draft)).queues, [
          ['alpha:F-001-T01'],
          ['beta:F-002-T01'],
          ['gamma:F-003-T01'],
        ]);
        await until(
          `document.querySelector('[data-testid="wg-sec-queues"]').textContent.includes(${jsString(words.draft)})`,
          10000,
        );

        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the Queues section');
        const shots = async (/** @type {number} */ width) => {
          for (const mode of process.env.NERV_SHOTS ? ['light', 'dark'] : []) {
            await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
            await evaluate(
              `document.querySelector('[data-testid="wg-sec-queues"]').scrollIntoView({ block: 'start' })`,
            );
            const shot = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(String(process.env.NERV_SHOTS), `queues-${language}-${width}-${mode}.png`),
              shot.data,
              'base64',
            );
          }
        };
        await shots(1440);

        // Phone width: no sideways scroll.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 390`, 10000);
        await shots(390);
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
