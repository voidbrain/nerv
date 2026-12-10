// @ts-check
// F-200-T01: the Workshop's Backlog view: pick a project, read its records in the solution order (then priority), each
// a row with its ID, title, kind, priority, status, area, steps done of total, hours left and forecast end; a row opens
// to its steps as bx-step-card rows, done records fold at the end. Read from the index's work_graph records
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
  ['en', { project: 'Project', steps: '1 of 2 steps', done: 'Done (1)', status: 'Open' }],
  ['it', { project: 'Progetto', steps: '1 di 2 passi', done: 'Fatti (1)', status: 'Aperto' }],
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
          node('alpha', 'F-001-T02', { placement: 3 }),
          node('alpha', 'F-001-T01', { state: 'done', remainingHours: 0 }),
          node('alpha', 'B-002-T01', { placement: 1, areas: ['speed'], area: 'speed' }),
          node('beta', 'F-009-T01', { placement: 2 }),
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
          await until(`!!${button('wg-view-backlog')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
          await evaluate(`${button('wg-view-backlog')}.click()`);
          const view = `document.querySelector('[data-testid="wg-backlog"]')`;
          await until(`!!${view}?.querySelector('[data-testid="bl-record"]')`, 10000);
          assert.match(await evaluate(`${view}.querySelector('label').textContent`), new RegExp(says.project));

          // The first project is picked: its open records in the order of their first placed step, done ones folded.
          const ids = `[...${view}.querySelectorAll('[data-testid="bl-record"]')].map((r) => r.dataset.record)`;
          assert.deepEqual(await evaluate(ids), ['alpha:B-002', 'alpha:F-001', 'alpha:F-004']);
          const f001 = `${view}.querySelector('[data-record="alpha:F-001"]')`;
          const line = await evaluate(`${f001}.querySelector('summary').textContent`);
          for (const part of ['F-001', 'Invented record F-001', 'P1', says.status, 'core', says.steps, '2 h'])
            assert.ok(line.includes(part), `${part} in ${line}`);
          assert.equal(await evaluate(`${view}.querySelector('[data-testid="bl-done"] details').open`), false);
          assert.ok(
            (await evaluate(`${view}.querySelector('[data-testid="bl-done"] summary').textContent`)).includes(
              says.done,
            ),
          );

          // A row opens to its steps as step cards, with the meter of its steps.
          await evaluate(`${f001}.querySelector('summary').click()`);
          await until(`${f001}.querySelectorAll('bx-step-card').length === 2`, 5000);
          assert.equal(await evaluate(`${f001}.querySelector('bx-meter') !== null`), true);

          // Another project shows its own records.
          await evaluate(
            `(() => { const s = ${view}.querySelector('select'); s.value = 'beta'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${ids}.join() === 'beta:F-009'`, 5000);

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), { violations: [], undecided: [] }, 'axe');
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
