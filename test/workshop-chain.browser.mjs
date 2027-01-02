// @ts-check
// F-164-T64: the Workshop's longest chain and its gaps, in Chrome (run `npm run build` first): the chain across all
// projects with what it does not count yet, each kind of gap that is not zero said in words, never bare numbers
// between slashes nor "partial" alone; each count opens the list of what it counts, and an item opens the task panel;
// a picked goal's line says the same for its chain. Italian and English; axe; phone width. Neutral invented data.
// F-169-T10 (deliberate, owner 2026-12-05, choosing where it goes: "summary"): the chain leaves the Workshop top and
// is one muted sentence on the Summary tab that says what the uncounted part means; an item opens the Steps tab's
// task panel.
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
// F-169-T10: with the chain on Summary, the charts below it are read by their own test once they hold still (F-166-T13).
const AXE_SUMMARY = axeRun('nerv-live-index-card', { '[data-testid="li-charts"]': 'read by the Summary chart tests' });
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      chain: 'Longest chain across all projects',
      noSteps: 'records with no steps yet',
      notCounted: 'not counting',
      meaning: 'their time is not known yet',
    },
  ],
  [
    'it',
    {
      chain: 'Catena più lunga fra tutti i progetti',
      noSteps: 'record ancora senza passi',
      notCounted: 'senza contare',
      meaning: 'il loro tempo non si conosce ancora',
    },
  ],
])) {
  test(
    `the longest chain and its gaps read as one sentence on Summary (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-chain-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-chain-home-'));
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
        nodes: [step('alpha:F-001-T01'), step('alpha:F-001-T02', { dependsOn: ['alpha:F-001-T01'] })],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }],
        repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
        criticalPath: ['alpha:F-001-T01', 'alpha:F-001-T02'],
        totalHours: 16.75,
        partial: true,
        gaps: {
          recordsWithoutSteps: ['alpha:F-001-T02', 'alpha:F-009'],
          missingEstimate: [],
          danglingPrerequisites: [],
          brokenChains: [],
        },
        goal: {
          target: 'alpha:F-001-T02',
          title: 'Invented goal',
          openSteps: ['alpha:F-001-T01', 'alpha:F-001-T02'],
          agentHours: 4,
          ownerHours: 0,
          criticalPathHours: 4,
          criticalPath: ['alpha:F-001-T01', 'alpha:F-001-T02'],
          partial: true,
        },
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      });
      const token = 'c'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const block = `document.querySelector('[data-testid="li-summary-chain"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-goal-summary"]')`, 30000);
          assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-chain"]')`), false, 'not on the top');
          assert.doesNotMatch(
            await evaluate(`document.querySelector('nerv-work-graph .wg-summary')?.textContent ?? ''`),
            /\d/,
            'the toolbar no longer repeats the critical path',
          );

          // The goal line says what its chain leaves out, never "partial" alone.
          const goal = await evaluate(`document.querySelector('[data-testid="wg-goal-summary"]').textContent`);
          assert.ok(goal.includes(words.notCounted), goal);

          // On Summary, one muted sentence that says what the uncounted part means.
          await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
          await until(`!!${block}`, 10000);
          assert.equal(await evaluate(`${block}.tagName`), 'P');
          const text = await evaluate(`${block}.textContent.replace(/\\s+/g, ' ')`);
          for (const part of [words.chain, '16.75', words.notCounted, words.noSteps, '2', words.meaning])
            assert.ok(text.includes(part), `${part} in "${text}"`);
          assert.doesNotMatch(text, / \/ /, 'no bare numbers between slashes');

          // A count opens the list of what it counts; an item opens the task panel.
          await evaluate(`document.querySelector('[data-testid="wg-chain-count"] button').click()`);
          await until(`document.querySelectorAll('[data-testid="wg-chain-item"]').length === 2`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE_SUMMARY), NO_FINDINGS, 'axe with the list open');
          await evaluate(`document.querySelector('[data-testid="wg-chain-item"] button').click()`);
          await until(
            `document.querySelector('#wg-panel-title')?.textContent.trim() === 'Invented step alpha:F-001-T02'`,
            10000,
          );
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);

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
}
