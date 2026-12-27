// @ts-check
// F-164-T55: the treemap drills down, in Chrome (run `npm run build` first): projects first, a click opens a
// project's areas, then an area's records, then a record's steps, with a breadcrumb back; every box names itself on
// hover and focus; zoom is off in this layout; a focused step still highlights its lineage. Italian and English; axe
// clean; phone width. Neutral invented data.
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

for (const [language, words] of /** @type {const} */ ([
  ['en', { all: 'All projects', colour: 'Colour by', pr: 'In PR #4', code: 'Code' }],
  ['it', { all: 'Tutti i progetti', colour: 'Colora per', pr: 'In PR #4', code: 'Codice' }],
])) {
  test(
    `the treemap opens projects, areas, records and steps one level at a time (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-treemap-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-treemap-home-'));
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
          step('alpha:F-001-T01', { category: 'code', runner: 'claude' }),
          step('alpha:F-001-T02', {
            state: 'locked',
            dependsOn: ['alpha:F-001-T01'],
            prs: [{ number: 4, state: 'open', ci: 'pending' }],
          }),
          step('alpha:F-002-T01', { areas: ['docs'], area: 'docs' }),
          step('grover:F-010-T01', { remainingHours: 4 }),
        ],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', crossRepo: false }],
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'grover', emoji: null, label: 'Beta' },
        ],
      });
      const batch = {
        queue: 1,
        batch: 1,
        frozen: new Date().toISOString(),
        note: '',
        steps: [{ step: 'alpha:F-001-T01', state: 'open', pr: null, note: null }],
      };
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        queueBatches: () => [batch],
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      });
      const token = 't'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const heads = (kind) => `[...document.querySelectorAll('[data-testid="wg-head-${kind}"]')]`;
      const crumbs = `[...document.querySelectorAll('[data-testid="wg-tm-crumb"]')].map((c) => c.textContent.trim())`;
      const drill = (kind, key) => `${heads(kind)}.find((h) => h.dataset.key === ${JSON.stringify(key)}).click()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-layout-treemap"] button')`, 30000);
          await evaluate(`document.querySelector('[data-testid="wg-layout-treemap"] button').click()`);

          // Projects first: two boxes, each a button that names itself; no steps, no zoom.
          await until(`${heads('project')}.length === 2`, 10000);
          assert.equal(await evaluate(`document.querySelectorAll('.wg-tile').length`), 0);
          // F-205-T03 (requirement changed, owner 2026-12-11): the zoom is the Graph's only; no zoom control here.
          assert.equal(await evaluate(`!!document.querySelector('[data-testid^="wg-zoom"]')`), false, 'zoom is off');
          assert.deepEqual(await evaluate(`${heads('project')}.map((h) => [h.tagName, h.getAttribute('title')])`), [
            ['BUTTON', 'Alpha'],
            ['BUTTON', 'Beta'],
          ]);
          assert.deepEqual(await evaluate(crumbs), [words.all]);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the projects');

          // F-164-T74, F-164-T84 (requirement changed, owner 2026-12-06: projects were striped, Area left them blank and
          // Area was not the default): the top level is always each project's colour, with a legend naming each colour;
          // inside a project, by Area (now the default) each area its own colour, by Project the project's; the
          // choice is kept on this device.
          const colours = (kind) => `${heads(kind)}.map((h) => h.style.getPropertyValue('--wg-tm-colour'))`;
          const legend = `[...document.querySelectorAll('[data-testid="wg-tm-legend"] li')].map((l) => l.textContent.trim())`;
          const colourBy = (v) =>
            `(() => { const s = document.querySelector('[data-testid="wg-tm-colour"]'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change')); })()`;
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-tm-colour"]').closest('label').textContent.trim().startsWith(${JSON.stringify(words.colour)})`,
            ),
            true,
          );
          assert.equal(await evaluate(`document.querySelector('[data-testid="wg-tm-colour"]').value`), 'area');
          const byProject = await evaluate(colours('project'));
          assert.ok(byProject.every(Boolean) && byProject[0] !== byProject[1], 'each project its own colour');
          assert.deepEqual(await evaluate(legend), ['🚦 Alpha', 'Beta']);
          await evaluate(drill('project', 'alpha'));
          await until(`${heads('area')}.length === 2`, 5000);
          assert.deepEqual((await evaluate(legend)).sort(), ['core', 'docs']);
          const byArea = await evaluate(colours('area'));
          assert.ok(byArea.every(Boolean) && byArea[0] !== byArea[1], 'each area its own colour');
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the legend');
          await evaluate(colourBy('project'));
          await until(`${legend}.length === 1`, 5000);
          const inProject = await evaluate(colours('area'));
          assert.equal(inProject[0], byProject[0], 'by Project, the areas take their project colour');
          assert.equal(inProject[1], byProject[0]);
          assert.equal(JSON.parse(await evaluate(`localStorage.getItem('nerv.workshop.layout')`)).colour, 'project');
          await evaluate(`document.querySelectorAll('[data-testid="wg-tm-crumb"]')[0].click()`);
          await until(`${legend}.length === 2`, 5000);

          // A project opens its areas, an area its records, a record its steps.
          await evaluate(drill('project', 'alpha'));
          await until(`${heads('area')}.length === 2`, 5000);
          assert.deepEqual(await evaluate(crumbs), [words.all, 'Alpha']);
          await evaluate(drill('area', 'alpha:core'));
          await until(`${heads('record')}.length === 1`, 5000);
          await evaluate(drill('record', 'alpha:F-001'));
          await until(`document.querySelectorAll('.wg-tile').length === 2`, 5000);
          assert.deepEqual(await evaluate(crumbs), [words.all, 'Alpha', 'core', 'F-001']);
          // Every tile is Bricks' step card in its box size, filling the room its hours give it, in the colour the
          // switch gives its area (the legend's), and says what NERV knows of the step.
          const tile = (id) => `document.querySelector('.wg-tile[data-node-id="${id}"]')`;
          const box = (id) => `${tile(id)}.querySelector('.bx-sc[data-size="box"]')`;
          const tiles = await evaluate(`[...document.querySelectorAll('.wg-tile')].map((e) => {
            const card = e.querySelector('.bx-sc[data-size="box"]'), a = e.getBoundingClientRect(), b = card?.getBoundingClientRect();
            return [e.tagName, !!b && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1]; })`);
          assert.deepEqual(tiles, Array(2).fill(['BX-STEP-CARD', true]));
          const fill = (id) => evaluate(`getComputedStyle(${box(id)}).backgroundColor`);
          const mixed = (colour) =>
            evaluate(`(() => { const p = document.createElement('i'); p.style.background = 'color-mix(in srgb, ${colour} 38%, var(--panel))';
              ${tile('alpha:F-001-T01')}.parentElement.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })()`);
          const swatch = `document.querySelector('[data-testid="wg-tm-legend"] .wg-tm-swatch').style.background`;
          assert.equal(await fill('alpha:F-001-T01'), await mixed(await evaluate(swatch)), 'the legend colour');
          await evaluate(colourBy('area'));
          await until(`/core/.test(document.querySelector('[data-testid="wg-tm-legend"]').textContent)`, 5000);
          assert.equal(await fill('alpha:F-001-T01'), await mixed(await evaluate(swatch)), 'by area too');
          const button = (id) => `${tile(id)}.querySelector('button')`;
          const name = await evaluate(`${button('alpha:F-001-T01')}.getAttribute('aria-label')`);
          for (const part of ['Alpha', words.code, 'F-001-T01', 'Invented step', '2h', 'Q-01', 'claude'])
            assert.ok(name.includes(part), `${part} in ${name}`);
          assert.ok((await evaluate(`${tile('alpha:F-001-T01')}.textContent`)).includes('Q-01'), 'the queue shows');
          assert.ok((await evaluate(`${tile('alpha:F-001-T02')}.textContent`)).includes(words.pr));
          assert.match(await evaluate(`${button('alpha:F-001-T02')}.getAttribute('title')`), /alpha:F-001-T02/);

          // A focused step still highlights its lineage.
          await evaluate(`${button('alpha:F-001-T02')}.focus()`);
          await until(`${box('alpha:F-001-T01')}.dataset.highlight === 'lineage'`, 5000);
          await evaluate(`document.activeElement?.blur()`);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the steps');

          // A press opens the task panel; closing it gives the focus back to the tile.
          await evaluate(`${button('alpha:F-001-T01')}.click()`);
          await until(`!!document.querySelector('[data-testid="wg-panel-close"]')`, 5000);
          await evaluate(`document.querySelector('[data-testid="wg-panel-close"]').click()`);
          await until(`document.activeElement === ${button('alpha:F-001-T01')}`, 5000);

          // The breadcrumb goes back a level, or to all projects.
          await evaluate(`document.querySelectorAll('[data-testid="wg-tm-crumb"]')[1].click()`);
          await until(`${heads('area')}.length === 2`, 5000);
          await evaluate(`document.querySelectorAll('[data-testid="wg-tm-crumb"]')[0].click()`);
          await until(`${heads('project')}.length === 2`, 5000);

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(
            `(() => { const w = document.querySelector('[data-testid="wg-svg-wrap"]'); return w.scrollWidth <= w.clientWidth + 1; })()`,
            10000,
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
    },
  );
}
