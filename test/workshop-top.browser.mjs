// @ts-check
// F-169-T10 (owner 2026-12-05, a screenshot of the Workshop top: "Refresh can go in the header", "search and filters
// can go one line", "chart cannot start mid page"): the page header is one line with the snapshot age, the index
// screen link, Refresh (an icon button with a name) and Back to the dashboard; the tabs sit on the panel's title line;
// the search and the Project, Lane and Goal filters (the Area filter went in F-164-T86) share one line, each filter named by its placeholder and
// label; the longest-chain line is gone from the top, so at 1440 px the steps view starts in the window's top
// quarter. At 390 px nothing scrolls sideways. Italian and English; axe clean. In Chrome (run `npm run build` first).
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

const AXE = axeRun('nerv-dashboard');
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { refresh: 'Refresh', lane: 'Lane', goal: 'Goal', names: ['Lane', 'Goal'] }],
  ['it', { refresh: 'Aggiorna', lane: 'Corsia', goal: 'Obiettivo', names: ['Corsia', 'Obiettivo'] }],
])) {
  test(`the Workshop top takes few lines (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-top-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-top-home-'));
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
      facets: { repos: ['alpha'], lanes: ['agent'], areas: ['core'] },
      repos: [{ id: 'alpha', emoji: '🚦', label: 'Alpha' }],
      criticalPath: ['alpha:F-001-T01', 'alpha:F-001-T02'],
      totalHours: 16.75,
      partial: true,
      gaps: { recordsWithoutSteps: ['alpha:F-009'], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      // B-610: the header's answer comes a second after the steps', as it can on a busy machine.
      liveIndex: async () => {
        await new Promise((done) => setTimeout(done, 1000));
        return { state: 'ready', screen: 'http://127.0.0.1/', snapshot: new Date().toISOString(), unknown: [] };
      },
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('.wg-node-box') && !!${q('[data-testid="wg-filter-goal"]')}`, 30000);
        // B-610: the header's data and the language are answers of their own; the steps can be drawn before them.
        await until(
          `!!${q('[data-testid="ws-age"]')} && !!${q('[data-testid="ws-screen"]')} && document.documentElement.lang === '${language}'`,
          30000,
        );

        // The header: one line with the snapshot age, the index screen, Refresh (named) and Back to the dashboard.
        const head = await evaluate(`(() => {
          const h = document.querySelector('nerv-page-header');
          const refresh = h.querySelector('[data-testid="ws-refresh"] button');
          const tops = [...h.querySelector('header').children]
            .map((c) => c.getBoundingClientRect())
            .filter((r) => r.height > 0)
            .map((r) => Math.round(r.top + r.height / 2));
          return {
            back: !!h.querySelector('a[href="/full"]'),
            age: !!h.querySelector('[data-testid="ws-age"]'),
            screen: !!h.querySelector('[data-testid="ws-screen"]'),
            refresh: refresh?.getAttribute('aria-label') ?? null,
            oneLine: Math.max(...tops) - Math.min(...tops) < 12,
            bar: !!document.querySelector('.ws-bar'),
          };
        })()`);
        assert.deepEqual(head, {
          back: true,
          age: true,
          screen: true,
          refresh: words.refresh,
          oneLine: true,
          bar: false,
        });

        // The tabs on the panel's title line; the search and the two filters on one line, named (F-164-T86, deliberate:
        // no Area filter; F-169-T15, deliberate: no Project filter).
        assert.equal(await evaluate(`!!document.querySelector('.bx-card-head [data-testid="li-tab-graph"]')`), true);
        const line = await evaluate(`(() => {
          const mid = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
          const search = mid(document.querySelector('nerv-live-index-search input'));
          const boxes = ['lane', 'goal'].map((f) => document.querySelector('[data-testid="wg-filter-' + f + '"] input'));
          return {
            sameLine: boxes.every((b) => Math.abs(mid(b) - search) < 8),
            names: boxes.map((b) => [b.getAttribute('placeholder'), b.getAttribute('aria-label')]),
          };
        })()`);
        assert.equal(line.sameLine, true, 'search and filters share one line');
        assert.deepEqual(line.names[0], [words.lane, words.lane]);
        assert.deepEqual(line.names[1], [words.goal, words.goal]);
        // B-241 (owner 2026-12-06, four pickers reading "All", "All", "All", "None (full graph)": "all, all, all. all
        // what?"): each filter shows its name beside its value, as visible text, not only as a placeholder or label.
        const shown = await evaluate(`['lane', 'goal'].map((f) => {
          const box = document.querySelector('[data-testid="wg-filter-' + f + '"]').closest('.wg-filters > *');
          const name = [...box.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() && !e.closest('[role="listbox"]'));
          const r = name?.getBoundingClientRect();
          return name && r.width > 4 && r.height > 4 && name.checkVisibility() ? name.textContent.trim() : null;
        })`);
        assert.deepEqual(shown, words.names, 'each filter shows its name');

        // The longest chain left the top: the steps view (with its own toolbar, F-164-T70) starts in the top quarter.
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-chain"]')`), false);
        const view = await evaluate(`document.querySelector('nerv-work-graph').getBoundingClientRect().top`);
        assert.ok(view <= 900 / 4, `the steps view starts at ${view} px`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at 1440 px');

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`matchMedia('(max-width: 640px)').matches`, 5000);
        assert.ok(
          (await evaluate(`document.documentElement.scrollWidth`)) <= 390,
          'nothing scrolls sideways on the phone',
        );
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
