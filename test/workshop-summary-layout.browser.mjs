// @ts-check
// F-166-T31: the Summary's layout, in Chrome (run `npm run build` first): Charts, Projects (the whole solution first)
// and Areas are folding sections in that order, each fold kept on this device; a bar at the top stays in view while
// the tab scrolls and jumps to each section, opening it; the forecast settings are labelled fields with the label on
// top, the same height. F-166-T29: every chart counts the open steps, or all of them (the history) with the Workshop's
// one Show done setting, switched beside the chart buttons, and its title says which. Italian and English; axe clean.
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

const CHART_SVG = 'measured by textContrast in test/work-graph.browser.mjs';
const AXE = axeRun('[data-testid="li-summary"]', {
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  '[data-testid="li-summary-solution"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      sections: ['Charts', 'Projects', 'Rules', 'Roles', 'Areas'],
      queues: 'Queues in parallel',
      open: 'Open · Records by state',
      all: 'All (history) · Records by state',
      done: 'Done',
      hoursAll: 'Hours left and done by project, area and record',
      verify: '2 steps merged and waiting for a check',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      sections: ['Grafici', 'Progetti', 'Regole', 'Ruoli', 'Aree'],
      queues: 'Code in parallelo',
      open: 'Aperti · Schede per stato',
      all: 'Tutti (storico) · Schede per stato',
      done: 'Fatto',
      hoursAll: 'Ore, rimaste e fatte, per progetto, area e scheda',
      verify: '2 passi uniti a main e in attesa di verifica',
    },
  ],
])) {
  test(
    `the Summary folds into Charts, Projects and Areas with a bar that jumps to each (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-sm-layout-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-sm-layout-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, area) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        placement: n,
        remainingHours: 2,
        dependsOn: [],
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          node(1, 'core'),
          node(2, 'docs'),
          // F-166-T29: a finished record, counted only with the history.
          {
            ...node(3, 'core'),
            stepId: 'F-002-T01',
            id: 'alpha:F-002-T01',
            parent: 'F-002',
            status: 'done',
            state: 'done',
            remainingHours: 0,
            actualHours: 1.5,
          },
          // F-166-T31: two steps merged and not yet verified, in two areas.
          { ...node(4, 'core'), status: 'implemented', remainingHours: 0 },
          { ...node(5, 'docs'), status: 'implemented', remainingHours: 0 },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const area = (rank, id) => ({
        rank,
        ref: `alpha:${id}`,
        repo: 'alpha',
        id,
        title: `Invented ${id}`,
        known: true,
        done: 0,
        implemented: 0,
        open: 1,
        hoursLeft: 2,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [area(1, 'core'), area(2, 'docs')] }),
        liveIndexHealth: () => ({
          state: 'ready',
          projects: [
            {
              repo: 'alpha',
              harnessVersion: '11.1.0',
              bricksVersion: null,
              latestBricks: null,
              lastAudit: '2026-12-02',
              reviews: [{ kind: 'audit', last: '2026-12-02', days: 7, due: '2026-12-09', overdue: false }],
            },
          ],
          solution: [{ kind: 'gap-review', last: '2026-12-05', next: null, state: 'due', evidence: null, gaps: 2 }],
        }),
      });
      const token = 'l'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const sections = `[...document.querySelectorAll('[data-testid="li-summary"] [data-testid^="sm-sec-"]')]`;
      const details = (id) => `document.querySelector('[data-testid="sm-sec-${id}"] details')`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const open = async () => {
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
            await until(
              `document.querySelector('[data-testid="li-tab-summary"]')?.textContent.trim() === ${JSON.stringify(words.tab)}`,
              30000,
            );
            await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
            await until(`${sections}.length === 5`, 15000);
          };
          await open();

          // Charts, Projects, Rules (F-256-T14), Roles (F-256-T15) and Areas in that order, each a fold, open by default.
          assert.deepEqual(
            await evaluate(`${sections}.map((s) => s.querySelector('summary').textContent.trim())`),
            words.sections,
          );
          for (const id of ['charts', 'projects', 'rules', 'roles', 'areas'])
            assert.equal(await evaluate(`${details(id)}.open`), true, id);
          // The whole solution first in Projects, then the projects compared.
          await until(
            `!!document.querySelector('[data-testid="sm-sec-projects"] [data-testid="li-summary-projects"]')`,
            10000,
          );
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="sm-sec-projects"] bx-data-table')].map((t) => t.dataset.testid).join(',')`,
            ),
            'li-summary-solution,li-summary-projects',
          );

          // The bar names the five sections and stays at the top while the tab scrolls.
          const bar = `document.querySelector('[data-testid="sm-bar"]')`;
          assert.deepEqual(
            await evaluate(`[...${bar}.querySelectorAll('button')].map((b) => b.textContent.trim())`),
            words.sections,
          );
          assert.equal(await evaluate(`getComputedStyle(${bar}).position`), 'sticky');

          // The forecast settings: a label on top of each field, both fields one height.
          const field = (id) => `document.querySelector('[data-testid="${id}"]')`;
          assert.ok(
            (await evaluate(`${field('sm-queues')}.closest('bx-form-field').textContent`)).includes(words.queues),
            'the queues field is labelled',
          );
          const box = (id) =>
            `(() => { const c = ${field(id)}.querySelector('select, input').getBoundingClientRect(); const l = ${field(id)}.closest('bx-form-field').querySelector('.bx-form-field-text').getBoundingClientRect(); return { top: Math.round(c.top - l.bottom), height: Math.round(c.height) }; })()`;
          const queues = await evaluate(box('sm-queues'));
          const hours = await evaluate(box('sm-hours'));
          assert.ok(queues.top >= 0 && hours.top >= 0, `labels on top: ${JSON.stringify([queues, hours])}`);
          assert.equal(queues.height, hours.height, 'one height');
          // F-181-T49: NERV's own rule makes Bricks' inner box fill the field, its label at the top and its control at the
          // bottom, however tall the row makes it.
          for (const id of ['sm-queues', 'sm-hours'])
            assert.deepEqual(
              await evaluate(
                `(() => { const f = ${field(id)}.closest('bx-form-field'); f.style.blockSize = '200px'; const b = f.querySelector('.bx-form-field-field'); const seen = [Math.round(b.getBoundingClientRect().height), getComputedStyle(b).justifyContent]; f.style.blockSize = ''; return seen; })()`,
              ),
              [200, 'space-between'],
              id,
            );
          // Bricks stretches the label inside that box itself, so the computed style alone would not tell NERV's rule for it.
          assert.equal(
            await evaluate(
              `(() => { const own = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r.selectorText?.includes('.sm-area-bar') && r.style.blockSize === '100%'); return [...document.querySelectorAll('.sm-area-bar .bx-form-field-text')].every((x) => own.some((r) => x.parentElement.matches(r.selectorText))); })()`,
            ),
            true,
            "NERV's rule names the class Bricks gives a label",
          );
          // B-319: both labels' tops and both fields' tops line up at every width (the longer label wrapped to two
          // lines and the row aligned the fields' bottoms, so the shorter label sat a line lower); when narrow the result
          // ("4 h a day", F-166-T31) goes below the fields.
          const tops = `(() => { const at = (id, sel) => (sel ? document.querySelector('[data-testid="' + id + '"]').closest('bx-form-field').querySelector(sel) : document.querySelector('[data-testid="' + id + '"]')).getBoundingClientRect(); return { labels: [at('sm-queues', '.bx-form-field-text').top, at('sm-hours', '.bx-form-field-text').top], fields: [at('sm-queues', 'select').top, at('sm-hours', 'input').top], fieldBottom: at('sm-hours', 'input').bottom, basis: at('sm-total').top }; })()`;
          for (const width of [320, 1024, 1600]) {
            await page('Emulation.setDeviceMetricsOverride', {
              width,
              height: 900,
              deviceScaleFactor: 1,
              mobile: false,
            });
            await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
            const at = await evaluate(tops);
            assert.ok(Math.abs(at.labels[0] - at.labels[1]) <= 1, `labels' tops at ${width} px: ${JSON.stringify(at)}`);
            assert.ok(Math.abs(at.fields[0] - at.fields[1]) <= 1, `fields' tops at ${width} px: ${JSON.stringify(at)}`);
            if (width === 320)
              assert.ok(at.basis >= at.fieldBottom, `the basis below the fields: ${JSON.stringify(at)}`);
          }
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });

          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');

          // Folding Areas is kept on this device; the bar opens it again and brings it into view.
          await evaluate(`${details('areas')}.querySelector('summary').click()`);
          await until(`!${details('areas')}.open`, 5000);
          await open();
          await until(`!!${details('areas')}`, 5000);
          assert.equal(await evaluate(`${details('areas')}.open`), false, 'the fold is kept');
          assert.equal(await evaluate(`${details('charts')}.open`), true);
          await evaluate(`[...${bar}.querySelectorAll('button')][4].click()`);
          await until(`${details('areas')}.open`, 5000);
          await until(
            `document.querySelector('[data-testid="sm-sec-areas"]').getBoundingClientRect().top < window.innerHeight`,
            5000,
          );

          // F-166-T29: the charts count the open steps until Show done, beside the chart buttons, adds the history.
          const title = (chart) => `document.querySelector('${chart} [id^="bx-chart-title"]')?.textContent.trim()`;
          const donut = title('bx-donut-chart');
          assert.equal(await evaluate(donut), words.open);
          const legend = `[...document.querySelectorAll('bx-donut-chart .bx-chart-frame-legend-label')].map((l) => l.textContent.trim())`;
          assert.ok(!(await evaluate(legend)).includes(words.done), 'no done record while Open');
          const toggle = `document.querySelector('[data-testid="li-charts-controls"] [data-testid="sm-chart-show-done"] [role="switch"]')`;
          assert.equal(await evaluate(`${toggle}.getAttribute('aria-checked')`), 'false');
          await evaluate(`${toggle}.click()`);
          await until(`${donut} === ${JSON.stringify(words.all)}`, 5000);
          assert.ok((await evaluate(legend)).includes(words.done), 'the done record with the history');
          assert.equal(await evaluate(title('bx-sunburst-chart')), words.hoursAll);
          // The one setting: the Areas section's switch says the same.
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="sm-show-done"] [role="switch"]').getAttribute('aria-checked')`,
            ),
            'true',
          );

          // F-166-T31: on a touch screen a tap opens the forecast's basis (an iPhone has no hover).
          const tip = `document.querySelector('[data-testid="sm-basis"] [role="tooltip"]')`;
          const seen = `!!${tip}?.checkVisibility({ checkVisibilityCSS: true })`;
          await page('Emulation.setTouchEmulationEnabled', { enabled: true });
          await evaluate(
            `document.querySelector('[data-testid="sm-basis"] button').scrollIntoView({ block: 'center' })`,
          );
          assert.equal(await evaluate(seen), false, 'the basis is closed');
          const at = await evaluate(
            `(() => { const b = document.querySelector('[data-testid="sm-basis"] button').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
          );
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await until(seen, 5000);
          await page('Emulation.setTouchEmulationEnabled', { enabled: false });

          // The steps merged and waiting for a check are a link to them in the Workshop, where Hide to verify, a folded
          // To verify column and a picked area would hide them.
          const click = (/** @type {string} */ sel) => evaluate(`document.querySelector('${sel}').click()`);
          await click('[data-testid="li-tab-graph"]');
          await until(`!!document.querySelector('[data-testid="wg-hide-verify"] button')`, 15000);
          await click('[data-testid="wg-hide-verify"] button');
          await until(`!!document.querySelector('bx-button.area[data-area="alpha:core"]')`, 10000);
          await click('bx-button.area[data-area="alpha:core"] button');
          await evaluate(`localStorage.setItem('nerv.workshop.folded', '{"cols":["verify"],"rows":[]}')`);
          await click('[data-testid="li-tab-summary"]');
          const link = `document.querySelector('[data-testid="sm-sec-projects"] [data-testid="li-summary-to-verify"] button')`;
          await until(`!!${link}`, 10000);
          assert.equal(await evaluate(`${link}.textContent.trim()`), words.verify);
          await evaluate(`${link}.click()`);
          const card = (/** @type {number} */ n) =>
            `document.querySelector('.wg-node[data-node-id="alpha:F-001-T0${n}"]')`;
          await until(`!!${card(4)} && !!${card(5)}`, 15000);
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="wg-hide-verify"] button').getAttribute('aria-checked')`,
            ),
            'false',
            'Hide to verify is off',
          );
          // Both stand under the To verify column's head, the second of the Kanban's states.
          assert.equal(
            await evaluate(
              `(() => { const head = document.querySelectorAll('[data-testid="wg-head-col"]')[1].getBoundingClientRect(); return [${card(4)}, ${card(5)}].every((c) => { const b = c.getBoundingClientRect(); return b.left >= head.left - 8 && b.right <= head.right + 8; }); })()`,
            ),
            true,
            'in the To verify column',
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
