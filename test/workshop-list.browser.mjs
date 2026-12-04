// @ts-check
// F-164-T23: Your turn moves into the Workshop as its List view, in Chrome (run `npm run build` first): no Your turn
// tab; Graph · List · Tree; List shows every open owner step in queue order with its project, step and record IDs,
// kind, area and owner hours; the kind filter; a click opens the task panel, which links the step's procedure,
// rendered inside NERV, with Open on GitHub beside it. Axe clean; phone width. Neutral invented data.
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
const NO_FINDINGS = { violations: [], undecided: [] };

test(
  'the List view: owner steps in queue order, kind filter, procedure link in the panel',
  { timeout: 180000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-list-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-list-home-'));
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
      source: {
        file: `docs/work/tasks/${id.split(':')[1]}.json`,
        url: `https://github.com/example/${id.split(':')[0]}/blob/abc1234/docs/work/tasks/${id.split(':')[1]}.json`,
      },
      ...extra,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        step('alpha:F-001-T01'),
        step('alpha:F-001-T02', { ownerKind: 'decision', ownerHours: 1, title: 'Choose the paint colour' }),
        step('beta:F-010-T01', {
          ownerKind: 'procedure',
          ownerHours: 0.5,
          area: 'docs',
          areas: ['docs'],
          title: 'Check the hall lights',
        }),
        step('beta:F-010-T02', { ownerKind: 'procedure', ownerHours: 1, state: 'done', title: 'Already done' }),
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
      liveIndexRecord: (ref) => ({
        state: 'ready',
        html: `<p>Record ${ref}</p>`,
        truncated: false,
        ownerLink: ref === 'beta:F-010-T01' ? 'docs/acceptance/hall-lights.md' : null,
      }),
      workshopDoc: (repo, file) => ({ state: 'ready', html: `<h1>Procedure ${repo} ${file}</h1>` }),
    });
    const token = 'q'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const rows = `[...document.querySelectorAll('[data-testid="wg-list-row"]')]`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        // The Workshop opens first; the Your turn tab is gone.
        await until(`!!document.querySelector('[data-testid="wg-view-list"]')`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').getAttribute('aria-selected')`),
          'true',
        );
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="li-tab-list"]')`), false);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('nerv-work-graph .wg-bar [role="group"]')[0].querySelectorAll('button')].map((b) => b.textContent.trim())`,
          ),
          ['Graph', 'List', 'Tree'],
        );

        // List: the open owner steps in queue order, each with project, IDs, kind, area and owner hours.
        await evaluate(`document.querySelector('[data-testid="wg-view-list"]').click()`);
        await until(`${rows}.length === 2`, 10000);
        assert.deepEqual(await evaluate(`${rows}.map((r) => r.dataset.nodeId)`), ['alpha:F-001-T02', 'beta:F-010-T01']);
        const first = await evaluate(`${rows}[0].textContent.replace(/\\s+/g, ' ').trim()`);
        for (const part of ['Alpha', 'F-001-T02', 'F-001', 'Decide', 'core', '1 h', 'Choose the paint colour'])
          assert.ok(first.includes(part), `${part} in "${first}"`);
        assert.match(await evaluate(`${rows}[1].textContent`), /Do[\s\S]*docs[\s\S]*0\.5 h/);

        // The kind filter.
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="wg-list-kind"]'); s.value = 'procedure'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`${rows}.length === 1`, 5000);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the list');

        // A click opens the task panel; it links the procedure, rendered here, with Open on GitHub beside it.
        await evaluate(`${rows}[0].click()`);
        await until(`!!document.querySelector('[data-testid="wg-owner-link"]')`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('#wg-panel-title').textContent.trim()`),
          'Check the hall lights',
        );
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="wg-owner-link-github"]').href`),
          'https://github.com/example/beta/blob/abc1234/docs/acceptance/hall-lights.md',
        );
        await evaluate(`document.querySelector('[data-testid="wg-owner-link"]').click()`);
        await until(
          `/Procedure beta docs\\/acceptance\\/hall-lights.md/.test(document.querySelector('[data-testid="wg-doc-body"]')?.textContent ?? '')`,
          10000,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the panel open');

        // Phone width: the list fits.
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
