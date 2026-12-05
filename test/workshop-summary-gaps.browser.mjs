// @ts-check
// F-166-T05: the Summary tab's Gap review, in Chrome (run `npm run build` first): each coordinator gap_review proposal
// with its kind, where (a link to the step when the graph knows it), evidence, proposal and owning repository; the
// repositories it could not read; Not set up shows the grant command. Italian and English; axe clean; phone width.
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
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', { 'bx-donut-chart svg': CHART_SVG, 'bx-stacked-bar-chart svg': CHART_SVG });
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { tab: 'Summary', title: 'Gap review', owner: 'Fix in' }],
  ['it', { tab: 'Riepilogo', title: 'Revisione delle lacune', owner: 'Da correggere in' }],
])) {
  test(`the Summary tab lists the Gap review proposals (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-gaps-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-gaps-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (id, state, /** @type {string | null} */ ownerKind = null) => ({
      id,
      repo: id.split(':')[0],
      stepId: id.split(':')[1],
      parent: id.split(':')[1].slice(0, 5),
      kind: 'step',
      title: `Invented step ${id}`,
      state,
      ownerKind,
      areas: ['core'],
      area: 'core',
      remainingHours: 1,
      dependsOn: [],
      source: {
        repo: id.split(':')[0],
        file: `docs/work/tasks/${id.split(':')[1]}.json`,
        commit: null,
        url: `https://github.com/example/${id.split(':')[0]}/blob/main/docs/work/tasks/${id.split(':')[1]}.json`,
      },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        node('alpha:F-001-T01', 'available'),
        node('alpha:F-001-T02', 'locked', 'decision'),
        node('beta:F-002-T01', 'done'),
      ],
      edges: [],
      repos: [
        { id: 'alpha', emoji: '🅰️', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRunway: () => ({
        state: 'ready',
        runway: [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 1 }],
        nothingToDo: [],
        unknown: [],
      }),
      liveIndexHealth: () => ({
        state: 'ready',
        projects: [{ repo: 'alpha', harnessVersion: '11.1.0', lastAudit: '2026-12-02', reviews: [] }],
      }),
      liveIndexGaps: () => ({
        state: 'ready',
        gaps: [
          {
            kind: 'No estimate',
            where: 'alpha:F-001-T02',
            evidence: 'F-001-T02 has no estimate',
            proposal: 'alpha: estimate F-001-T02',
            owner: 'alpha',
          },
          {
            kind: 'Behind the harness',
            where: 'beta .harness.json',
            evidence: 'beta follows 11.1.0; 11.2.0 is out',
            proposal: 'beta: reconcile to harness v11.2.0',
            owner: 'beta',
          },
        ],
        notServed: ['gamma: no local clone, so the kinds that read record text skip it'],
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const gaps = `document.querySelector('[data-testid="li-summary-gaps"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        // the language arrives from the service just after the first render
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]').textContent.trim() === ${JSON.stringify(words.tab)}`,
          10000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        await until(`${gaps}?.querySelectorAll('[data-testid="li-summary-gap"]').length === 2`, 10000);
        assert.equal(await evaluate(`${gaps}.querySelector('h3').textContent.trim()`), words.title);
        const first = await evaluate(
          `document.querySelector('[data-testid="li-summary-gap"]').textContent.replace(/\\s+/g, ' ')`,
        );
        for (const part of [
          'No estimate',
          'F-001-T02 has no estimate',
          'alpha: estimate F-001-T02',
          words.owner,
          '🅰️ Alpha',
        ])
          assert.ok(first.includes(part), `${part} in "${first}"`);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="li-summary-gap"] a')?.getAttribute('href')`),
          'https://github.com/example/alpha/blob/main/docs/work/tasks/F-001-T02.json',
          'where links to the step',
        );
        assert.equal(
          await evaluate(`document.querySelectorAll('[data-testid="li-summary-gap"]')[1].querySelector('a')`),
          null,
          'a place the graph does not know is plain text',
        );
        assert.match(await evaluate(`${gaps}.textContent`), /gamma: no local clone/);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Gap review');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        await svgStill(evaluate, 'nerv-live-index-card');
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
