// @ts-check
// F-164-T23, F-164-T52: the owner's to-do is its own Your turn tab beside the Workshop, whose switch is Graph · Tree
// (F-164-T52 changed F-164-T23's List view at the owner's word), in Chrome (run `npm run build` first): the tab shows
// every open owner step in queue order with its project, step and record IDs, kind, area and owner hours, its own
// count with owner hours, and the kind filter, without the graph's controls; a click opens the task panel, which links
// the step's procedure, rendered inside NERV, with Open on GitHub beside it. Axe clean; phone width. Neutral data.
// F-164-T76 (owner 2026-12-05, "i should align items (icons, titles, feat is duplicated)"): the rows are a grid, each
// part in its own column at the same place on every row, and the record ID is dropped (the step ID names it); on the
// phone icon, step ID and title share the first line, the rest goes on a second.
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
        // The Workshop opens first; its view picker (F-164-T70, requirement changed: it was Graph · Tree, now one picker
        // of named icons) is Graph, Tree, Kanban, Treemap and List; Your turn is a tab with its count.
        const todoTab = `document.querySelector('[data-testid="li-tab-todo"]')`;
        await until(`!!${todoTab} && !!document.querySelector('[data-testid="wg-view-tree"] button')`, 30000);
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').getAttribute('aria-selected')`),
          'true',
        );
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-view-list"]')`), false);
        assert.deepEqual(
          await evaluate(
            `[...document.querySelectorAll('nerv-work-graph .wg-bar [role="group"]')[0].querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))`,
          ),
          ['Graph', 'Tree', 'Kanban', 'Treemap', 'List'],
        );
        assert.equal(await evaluate(`${todoTab}.textContent.replace(/\\s+/g, ' ').trim()`), 'Your turn (2)');

        // Your turn: the open owner steps in queue order, each with project, IDs, kind, area and owner hours; its own
        // count with owner hours; none of the graph's controls.
        await evaluate(`${todoTab}.click()`);
        await until(`${rows}.length === 2`, 10000);
        assert.equal(await evaluate(`${todoTab}.getAttribute('aria-selected')`), 'true');
        assert.deepEqual(await evaluate(`${rows}.map((r) => r.dataset.nodeId)`), ['alpha:F-001-T02', 'beta:F-010-T01']);
        assert.equal(
          await evaluate(
            `document.querySelector('[data-testid="wg-todo-count"]').textContent.replace(/\\s+/g, ' ').trim()`,
          ),
          '2 steps · 1.5 h for you',
        );
        for (const id of ['wg-view-graph', 'wg-view-tree', 'wg-collapse-all', 'wg-show-done', 'wg-hl-chain'])
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="${id}"]')`),
            false,
            `${id} not in the to-do`,
          );
        assert.doesNotMatch(await evaluate(`document.querySelector('nerv-work-graph').textContent`), /Critical path/);
        const first = await evaluate(`${rows}[0].textContent.replace(/\\s+/g, ' ').trim()`);
        for (const part of ['Alpha', 'F-001-T02', 'F-001', 'Decide', 'core', '1 h', 'Choose the paint colour'])
          assert.ok(first.includes(part), `${part} in "${first}"`);
        assert.match(await evaluate(`${rows}[1].textContent`), /Do[\s\S]*docs[\s\S]*0\.5 h/);
        assert.equal(await evaluate(`document.querySelectorAll('nerv-work-graph .wg-list-record').length`), 0);
        const columns = [
          '.wg-list-icon',
          '.wg-list-project',
          '.wg-node-id',
          '.wg-list-kind',
          '.wg-node-title',
          '.wg-list-area',
          '.wg-node-meta',
        ];
        const lefts = (sel) => `${rows}.map((r) => Math.round(r.querySelector('${sel}').getBoundingClientRect().left))`;
        for (const sel of columns) {
          const at = await evaluate(lefts(sel));
          assert.equal(new Set(at).size, 1, `${sel} starts at the same place on every row: ${at}`);
        }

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
        // Lines by vertical extent: the first three overlap the step ID's line, the rest start below it.
        const lines = await evaluate(
          `(() => { const r = ${rows}[0]; const box = (sel) => { const b = r.querySelector(sel).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; }; return ['.wg-list-icon', '.wg-node-id', '.wg-node-title', '.wg-list-kind', '.wg-node-meta'].map(box); })()`,
        );
        const [, id] = lines;
        for (const [top, bottom] of lines.slice(0, 3))
          assert.ok(
            top < id[1] && bottom > id[0],
            `icon, step ID and title on the first line: ${JSON.stringify(lines)}`,
          );
        for (const [top] of lines.slice(3))
          assert.ok(top >= id[1], `the rest on a second line: ${JSON.stringify(lines)}`);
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
