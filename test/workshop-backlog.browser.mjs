// @ts-check
// F-200-T01: the Workshop's Backlog view: pick a project, read its records in the solution order (then priority), each
// a row with its ID, title, kind, priority, status, area, steps done of total, hours left and forecast end; a row opens
// to its steps as bx-step-card rows, done records fold at the end. F-201-T01: on a wide screen a Bricks table with
// % done in its own column, the ID opening the steps in place; at 320 px the list of disclosures. F-201-T03: All
// projects together, by area rank, then the solution order. Read from the index's work_graph records
// (coordinator:F-033-T34). In Chrome (run `npm run build` first), Italian and English, axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const node = (repo, id, extra = {}) => ({
  id: `${repo}:${id}`,
  repo,
  stepId: id,
  parent: id.slice(0, 5),
  kind: 'step',
  title: `Invented ${id}`,
  state: 'available',
  areas: ['core'],
  area: 'core',
  remainingHours: 2,
  dependsOn: [],
  ...extra,
});
const record = (repo, id, priority, extra = {}) => ({
  id: `${repo}:${id}`,
  repo,
  recordId: id,
  title: `Invented record ${id}`,
  kind: id[0],
  priority,
  status: 'Open',
  steps: 1,
  stepsDone: 0,
  ...extra,
});

for (const [language, says] of /** @type {const} */ ([
  ['en', { project: 'Project', steps: '1 of 2 steps', done: 'Done (1)', status: 'Open', feature: 'feature' }],
  ['it', { project: 'Progetto', steps: '1 di 2 passi', done: 'Fatti (1)', status: 'Aperto', feature: 'funzione' }],
])) {
  test(
    `the Backlog view lists a project's records by order and priority (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-backlog-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-backlog-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
          node('alpha', 'F-001-T02', { placement: 3, areaRank: 0 }),
          node('alpha', 'F-001-T01', { state: 'done', remainingHours: 0, areaRank: 0 }),
          node('alpha', 'B-002-T01', { placement: 1, areas: ['speed'], area: 'speed', areaRank: 1 }),
          node('beta', 'F-009-T01', { placement: 2, areaRank: 0 }),
        ],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🌱', label: 'Alpha' },
          { id: 'beta', emoji: '🪨', label: 'Beta' },
        ],
        records: [
          record('alpha', 'F-001', 'P1', { steps: 2, stepsDone: 1 }),
          record('alpha', 'B-002', 'P3'),
          record('alpha', 'F-004', 'P1', { status: 'Closed', stepsDone: 1 }),
          record('beta', 'F-009', 'P1'),
        ],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'd'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
          const view = `document.querySelector('[data-testid="wg-backlog"]')`;
          const openBacklog = async () => {
            await until(
              `!!${button('wg-view-backlog')} && !!document.querySelector('[data-testid="wg-stage"]')`,
              30000,
            );
            await evaluate(`${button('wg-view-backlog')}.click()`);
            await until(`!!${view}?.querySelector('[data-testid="bl-table"] tbody tr')`, 10000);
          };
          const projectKey = JSON.stringify('nerv.workshop.backlogProject');
          const pick = async (value) => {
            await evaluate(
              `(() => { const s = ${view}.querySelector('select'); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change')); })()`,
            );
          };
          await openBacklog();
          assert.equal(await evaluate(`localStorage.getItem(${projectKey})`), null);
          assert.match(await evaluate(`${view}.querySelector('label').textContent`), new RegExp(says.project));

          // The first project is picked: a table of its open records in the order of their first placed step, done ones
          // folded in a second table.
          const table = `${view}.querySelector('[data-testid="bl-table"]')`;
          const cells = (row) =>
            `[...${table}.querySelectorAll('tbody tr:not(.bx-data-table-panel-row)')[${row}].cells].map((c) => c.textContent.trim())`;
          await until(`${table}?.querySelectorAll('tbody tr').length === 2`, 10000);
          assert.deepEqual(
            await evaluate(`[...${table}.querySelectorAll('tbody tr')].map((r) => r.cells[1].textContent.trim())`),
            ['🌱 B-002', '🌱 F-001'],
          );
          // B-340-T01 (deliberate): the Order column comes first.
          assert.deepEqual((await evaluate(cells(1))).slice(1, 10), [
            '🌱 F-001',
            'Invented record F-001',
            says.feature,
            'P1',
            says.status,
            'core',
            says.steps,
            '50%',
            '2 h',
          ]);
          assert.equal(await evaluate(`${view}.querySelector('[data-testid="bl-done"] details').open`), false);
          assert.ok(
            (await evaluate(`${view}.querySelector('[data-testid="bl-done"] summary').textContent`)).includes(
              says.done,
            ),
          );

          // axe before a row opens: bx-step-card's row joins its name with " · " while its text has no spaces, which
          // axe reports as label-content-name-mismatch (🧱 bricks:B-025-T01; F-201-T02 adds the open rows to axe).
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');

          // The ID opens the row's steps in place, as step cards with the meter of its steps.
          await evaluate(`${table}.querySelectorAll('tbody tr')[1].querySelector('button').click()`);
          await until(`${table}.querySelectorAll('.bx-data-table-panel-row bx-step-card').length === 2`, 5000);
          assert.equal(await evaluate(`${table}.querySelector('.bx-data-table-panel-row bx-meter') !== null`), true);

          // At 320 px the table reflows to the list: each record a disclosure whose line says the same.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 320,
            height: 800,
            deviceScaleFactor: 1,
            mobile: true,
          });
          const ids = `[...${view}.querySelectorAll('[data-testid="bl-record"]')].map((r) => r.dataset.record)`;
          await until(`${ids}.length === 3`, 5000);
          assert.deepEqual(await evaluate(ids), ['alpha:B-002', 'alpha:F-001', 'alpha:F-004']);
          assert.equal(await evaluate(`${view}.querySelector('[data-testid="bl-table"]')`), null);
          const f001 = `${view}.querySelector('[data-record="alpha:F-001"]')`;
          const line = await evaluate(`${f001}.querySelector('summary').textContent`);
          for (const part of ['F-001', 'Invented record F-001', 'P1', says.status, 'core', says.steps, '2 h'])
            assert.ok(line.includes(part), `${part} in ${line}`);
          assert.deepEqual(
            await evaluate(axeRun('nerv-live-index-card')),
            { violations: [], undecided: [] },
            'axe 320',
          );
          await evaluate(`${f001}.querySelector('summary').click()`);
          await until(`${f001}.querySelectorAll('bx-step-card').length === 2`, 5000);
          assert.equal(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            true,
            'nothing scrolls sideways at 320 px',
          );

          // Another project shows its own records.
          await pick('beta');
          await until(`${ids}.join() === 'beta:F-009'`, 5000);

          // F-201-T03: All projects, from the API's records through the page: every project's records by area rank,
          // then the solution order, with a Project column.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await pick('*');
          await until(`${table}?.querySelectorAll('tbody tr').length === 3`, 5000);
          assert.deepEqual(
            await evaluate(
              `[...${table}.querySelectorAll('tbody tr')].map((r) => [r.cells[1].textContent.trim(), r.cells[2].textContent.trim()])`,
            ),
            [
              ['🪨 F-009', 'Beta'],
              ['🌱 F-001', 'Alpha'],
              ['🌱 B-002', 'Alpha'],
            ],
          );
          assert.equal(await evaluate(`${table}.querySelector('th:nth-child(3)').textContent.trim()`), says.project);
          assert.deepEqual(
            await evaluate(axeRun('nerv-live-index-card')),
            { violations: [], undecided: [] },
            'axe all',
          );

          // B-629: the picked project (or All projects) is remembered on this device across reloads; an unknown key
          // falls back to the first project without overwriting storage.
          const reload = async () => {
            await page('Page.reload', {});
            await openBacklog();
          };
          const rowIds = `[...${table}.querySelectorAll('tbody tr')].map((r) => r.cells[1].textContent.trim())`;

          assert.equal(await evaluate(`localStorage.getItem(${projectKey})`), '*');
          await reload();
          await until(`${table}?.querySelectorAll('tbody tr').length === 3`, 5000);
          assert.equal(await evaluate(`${view}.querySelector('select').value`), '*');
          assert.deepEqual(await evaluate(rowIds), ['🪨 F-009', '🌱 F-001', '🌱 B-002']);

          await pick('beta');
          await until(`${table}?.querySelectorAll('tbody tr').length === 1`, 5000);
          assert.equal(await evaluate(`localStorage.getItem(${projectKey})`), 'beta');
          await reload();
          await until(`${table}?.querySelectorAll('tbody tr').length === 1`, 5000);
          assert.equal(await evaluate(`${view}.querySelector('select').value`), 'beta');
          assert.deepEqual(await evaluate(rowIds), ['🪨 F-009']);

          await evaluate(`localStorage.setItem(${projectKey}, 'missing')`);
          await reload();
          await until(`${table}?.querySelectorAll('tbody tr').length === 2`, 5000);
          assert.equal(await evaluate(`${view}.querySelector('select').value`), 'alpha');
          assert.deepEqual(await evaluate(rowIds), ['🌱 B-002', '🌱 F-001']);
          assert.equal(await evaluate(`localStorage.getItem(${projectKey})`), 'missing');
          await evaluate(`localStorage.removeItem(${projectKey})`);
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
