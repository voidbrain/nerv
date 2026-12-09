// @ts-check
// F-164-T58: the List layout of the Workshop graph, in Chrome (run `npm run build` first): every open step top down
// in queue order, one row each with its rank, project icon, step ID, title, state in words, hours and area colour; its
// dependencies as arcs in a gutter beside the rows, switchable, with no flow lines; hover lights a row's lines; a click
// opens the task panel. Italian and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

// The step in an open PR is a striped card; its text contrast on both stripes is measured in workshop-verify.
const AXE_ROWS = axeRun('nerv-live-index-card', {
  '.wg-node-box.waiting': 'striped card, measured in workshop-verify.browser.mjs',
  // B-221: on Linux at phone width axe cannot read the background behind a row's state word (the row's own
  // highlight overlaps it); textContrast measures the rows below.
  '.wg-row-state': 'measured with textContrast below',
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  ['en', { list: 'List', state: /Available|Ready/ }],
  ['it', { list: 'Elenco', state: /Disponibile|Pronto/ }],
])) {
  test(
    `the List layout shows every step top down with its dependencies on the side (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-list-layout-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-list-layout-home-'));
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
          step('alpha:F-001-T02', {
            state: 'locked',
            dependsOn: ['alpha:F-001-T01'],
            prs: [{ number: 4, state: 'open', ci: 'pending' }],
          }),
          step('beta:F-010-T01', { remainingHours: 4 }),
        ],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }],
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
        liveIndexRecord: (ref) => ({ state: 'ready', html: `<p>Record ${ref}</p>`, truncated: false, ownerLink: null }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const rows = `[...document.querySelectorAll('.wg-node.wg-row')]`;
      const stage = `document.querySelector('[data-testid="wg-stage"]')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-layout-list"] button')`, 30000);
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-layout-list"] button').getAttribute('aria-label')`,
            ),
            words.list,
          );
          await evaluate(`document.querySelector('[data-testid="wg-layout-list"] button').click()`);
          await until(`${rows}.length === 3`, 10000);

          // Top down in rank order, one left edge; each row says its state in words.
          const laid = await evaluate(
            `${rows}.map((r) => [Number(r.querySelector('.wg-rank').textContent), r.offsetTop, r.offsetLeft])`,
          );
          assert.deepEqual(
            laid.map((r) => r[0]),
            [1, 2, 3],
          );
          assert.ok(laid[0][1] < laid[1][1] && laid[1][1] < laid[2][1], 'top down');
          assert.equal(new Set(laid.map((r) => r[2])).size, 1, 'one left edge');
          assert.match(
            await evaluate(
              `document.querySelector('.wg-node.wg-row[data-node-id="alpha:F-001-T01"] .wg-row-state').textContent`,
            ),
            words.state,
          );
          assert.match(
            await evaluate(`document.querySelector('.wg-node.wg-row[data-node-id="alpha:F-001-T01"]').textContent`),
            /F-001-T01[\s\S]*Invented step alpha:F-001-T01/,
          );

          // The dependency on the side, no flow lines; the flow switch is disabled in place (F-164-T70: requirement changed,
          // it was removed), the dependency switch stays.
          assert.equal(await evaluate(`${stage}.dataset.lines`), '1 dependency · 0 flow');
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-lines-flow"] button').getAttribute('aria-disabled')`,
            ),
            'true',
          );
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(`${stage}.dataset.lines === '0 dependency · 0 flow'`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(`${stage}.dataset.lines === '1 dependency · 0 flow'`, 5000);

          // Hover lights the row's line; a click opens the task panel.
          await evaluate(
            `document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').dispatchEvent(new MouseEvent('mouseenter'))`,
          );
          await until(`/^1 needs/.test(${stage}.dataset.highlight ?? '')`, 5000);
          await evaluate(
            `document.querySelector('.wg-node[data-node-id="alpha:F-001-T02"]').dispatchEvent(new MouseEvent('mouseleave'))`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE_ROWS), NO_FINDINGS, 'axe on the list');
          await evaluate(`document.querySelector('.wg-node[data-node-id="beta:F-010-T01"]').click()`);
          await until(
            `document.querySelector('#wg-panel-title')?.textContent.trim() === 'Invented step beta:F-010-T01'`,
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
          assert.deepEqual(await evaluate(AXE_ROWS), NO_FINDINGS, 'axe on the phone');
          assert.deepEqual(
            await evaluate(textContrast('nerv-live-index-card .wg-row-state')),
            [],
            'row state contrast on the phone',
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
