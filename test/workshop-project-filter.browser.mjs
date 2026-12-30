// @ts-check
// F-217-T02: the one project filter (F-217-T01's panel-head chip, the search popover's toggles) applies on the River:
// a project turned off leaves its batches' steps, its pool items and its dependency lines; on again, they come back.
// The River reads the Workshop's filtered graph, while its kept batches come from NERV's queue store. In Chrome (run
// `npm run build` first). English and Italian; axe. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { stackAll } from './fixtures/river-mock.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const CLOCK = pinClock();
const NO_FINDINGS = { violations: [], undecided: [] };
// bx-river draws its lines on an SVG over the river, so axe cannot decide the text under it: textContrast measures it.
const AXE = axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' });

for (const [language, words] of /** @type {const} */ ([
  ['en', { all: 'All projects', one: '1 of 2 projects', kept: '4 steps' }],
  ['it', { all: 'Tutti i progetti', one: '1 di 2 progetti', kept: '4 passi' }],
])) {
  test(
    `a project turned off in the chip leaves the River and comes back (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-filter-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-filter-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (repo, stepId, n, over = {}) => ({
        id: `${repo}:${stepId}`,
        repo,
        stepId,
        parent: stepId.slice(0, 5),
        kind: 'step',
        title: `${repo === 'beta' ? 'Shed lights' : 'Garden'} step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        placement: n,
        source: { file: `docs/work/tasks/${stepId}.json`, url: null },
        ...over,
      });
      const alpha = (n, over = {}) => node('alpha', `F-001-T${String(n).padStart(2, '0')}`, n, over);
      const beta = (n, over = {}) => node('beta', `F-010-T${String(n).padStart(2, '0')}`, n + 0.5, over);
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
          ...Array.from({ length: 6 }, (_, i) => alpha(i + 1)),
          ...Array.from({ length: 6 }, (_, i) => beta(i + 1)),
          // Alpha steps wait on a beta step: a dependency line across the two projects.
          // More than one batch holds, so the other queue has some: the order of a queue says its own (🧱 Bricks
          // B-106-T01), and only a batch of another queue has the line.
          ...Array.from({ length: 24 }, (_, i) => alpha(i + 7, { state: 'locked', dependsOn: ['beta:F-010-T01'] })),
        ],
        edges: Array.from({ length: 24 }, (_, i) => ({
          from: 'beta:F-010-T01',
          to: `alpha:F-001-T${String(i + 7).padStart(2, '0')}`,
          kind: 'dependency',
        })),
        repos: [
          { id: 'alpha', emoji: '🪴', label: 'Alpha' },
          { id: 'beta', emoji: '🔔', label: 'Beta' },
        ],
      });
      // Queue 1's batch is kept in NERV's queue store with steps of both projects, as an agent's freeze leaves it.
      const r = spawnSync(
        process.execPath,
        [
          '--import',
          'data:text/javascript,' + encodeURIComponent(CLOCK),
          'src/cli.ts',
          'queue',
          '1',
          'freeze',
          'alpha:F-001-T01',
          'beta:F-010-T01',
          'alpha:F-001-T02',
          'beta:F-010-T02',
        ],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
      );
      assert.equal(r.status, 0, r.stderr);
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4 });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        // No open PR wait: the real one asks gh about the invented repos, which only slows the kept batch's answer.
        queuePrWait: () => null,
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      const chip = `document.querySelector('[data-testid="li-project-chip"]')`;
      const chipButton = `${chip}?.querySelector('.bx-fc-chip button')`;
      const chipText = `${chipButton}?.textContent.trim()`;
      const chipBeta = `${chip}?.querySelector('bx-button[title="Beta"] button')`;
      // Everything the River says about a project: its text, names and titles, and the steps its bands and lines hold.
      const said = (repo) =>
        `(() => { const r = ${river}; const all = [r, ...r.querySelectorAll('*')]; const bits = all.flatMap((e) => [e.getAttribute('aria-label'), e.getAttribute('title'), ...Object.values(e.dataset ?? {})]); bits.push(r.innerText); return bits.filter((b) => b && (b.includes('${repo === 'beta' ? 'F-010-' : 'F-001-'}') || b.includes('${repo === 'beta' ? 'Shed lights' : 'Garden'}'))); })()`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-river')} && !!${chipButton}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${button('wg-view-river')}.click()`);
          await until(`!!${river}?.querySelector('bx-river bx-batch-band')`, 10000);
          // Every band's steps and every line, with the River's whole text and names.
          const state = `({ bands: [...${river}.querySelectorAll('bx-batch-band')].map((b) => b.textContent.replace(/\\s+/g, ' ')).join(' | '), needs: [...${river}.querySelectorAll('.bx-wg-line')].filter((g) => g.dataset.edgeKind === 'needs').length })`;
          const shown = async () => ({ ...(await evaluate(state)), beta: await evaluate(said('beta')) });
          // F-238-T08: every line with the switch on; bx-river draws them once it has measured itself.
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(`${state}.needs > 0`, 10000);
          // The kept batch comes from its own request: the River draws the order's batch until it answers.
          // Waiting with nothing done, it says its steps (Bricks F-033-T70).
          await until(`${state}.bands.includes('${words.kept}')`, 10000);
          await stackAll({ evaluate, until });
          const on = await shown();
          assert.match(on.bands, /🔔 F-010-T01 Shed lights/, 'the kept batch holds a Beta step');
          assert.match(on.bands, /🔔 F-010-T03 Shed lights/, 'a planned batch holds a Beta step');
          assert.ok(on.needs > 0, 'Garden steps wait on Beta: a dependency line');
          // Beta off in the chip: none of its steps, in a kept or a planned batch, nor its line.
          await evaluate(`${chipButton}.click()`);
          await until(`${chipButton}.getAttribute('aria-expanded') === 'true'`, 5000);
          await evaluate(`${chipBeta}.click()`);
          await until(`${chipText} === ${JSON.stringify(words.one)}`, 5000);
          await evaluate(`document.body.click()`);
          await until(`(${said('beta')}).length === 0`, 5000);
          const off = await shown();
          assert.deepEqual(off.beta, [], 'nothing of Beta on the River');
          assert.equal(off.needs, 0, 'no dependency line to a Beta step');
          assert.match(off.bands, /🪴 F-001-T01 Garden step 1/, 'Alpha stays');
          assert.match(off.bands, /(?<!\d)2 (steps|passi)/, "the kept batch counts Alpha's two steps");
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with Beta off');
          assert.deepEqual(await evaluate(textContrast('nerv-river')), [], 'every river text reads at WCAG AA');
          // On again: everything comes back.
          await evaluate(`${chipButton}.click()`);
          await until(`${chipButton}.getAttribute('aria-expanded') === 'true'`, 5000);
          await evaluate(`${chipBeta}.click()`);
          await until(`${chipText} === ${JSON.stringify(words.all)}`, 5000);
          await evaluate(`document.body.click()`);
          await until(`(${said('beta')}).length > 0 && ${state}.needs > 0`, 10000);
          assert.deepEqual(await shown(), on, 'Beta back as before');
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

// F-217-T03: the same filter on the Backlog: a project turned off leaves its records, its project in the picker and
// the forecast the Backlog computes from the remaining steps; on again, they come back.
for (const [language, words] of /** @type {const} */ ([
  ['en', { all: 'All projects', one: '1 of 2 projects' }],
  ['it', { all: 'Tutti i progetti', one: '1 di 2 progetti' }],
])) {
  test(
    `a project turned off in the chip leaves the Backlog and comes back (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-filter-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-filter-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const step = (repo, stepId, placement) => ({
        id: `${repo}:${stepId}`,
        repo,
        stepId,
        parent: stepId.slice(0, 5),
        kind: 'step',
        title: `Invented ${stepId}`,
        state: 'available',
        areas: ['core'],
        area: 'core',
        areaRank: 0,
        remainingHours: 2,
        dependsOn: [],
        placement,
      });
      const record = (repo, recordId) => ({
        id: `${repo}:${recordId}`,
        repo,
        recordId,
        title: `Invented record ${recordId}`,
        kind: recordId[0],
        priority: 'P1',
        status: 'Open',
        steps: 1,
        stepsDone: 0,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [...measuredSteps(), step('beta', 'F-009-T01', 1), step('alpha', 'F-001-T01', 2)],
        edges: [],
        repos: [
          { id: 'alpha', emoji: '🌱', label: 'Alpha' },
          { id: 'beta', emoji: '🪨', label: 'Beta' },
        ],
        records: [record('alpha', 'F-001'), record('beta', 'F-009')],
      });
      const store = new Store(':memory:', undefined, { home });
      // One queue, two hours a day: Beta's step fills the first day, so Alpha's ends a day later while Beta is on.
      store.forecastSettings().save({ queues: 1, hoursPerDay: 2 });
      Object.assign(store, {
        liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'b'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
      const view = `document.querySelector('[data-testid="wg-backlog"]')`;
      const table = `${view}?.querySelector('[data-testid="bl-table"]')`;
      const chip = `document.querySelector('[data-testid="li-project-chip"]')`;
      const chipButton = `${chip}?.querySelector('.bx-fc-chip button')`;
      const chipText = `${chipButton}?.textContent.trim()`;
      const chipBeta = `${chip}?.querySelector('bx-button[title="Beta"] button')`;
      const toggleBeta = async (evaluate, until, to) => {
        await evaluate(`${chipButton}.click()`);
        await until(`${chipButton}.getAttribute('aria-expanded') === 'true'`, 5000);
        await evaluate(`${chipBeta}.click()`);
        await until(`${chipText} === ${JSON.stringify(to)}`, 5000);
        await evaluate(`document.body.click()`);
      };
      // The rows: ID, project and forecast end; the picker's projects.
      const rows = `[...(${table}?.querySelectorAll('tbody tr:not(.bx-data-table-panel-row)') ?? [])].map((r) => [r.cells[1].textContent.trim(), r.cells[2].textContent.trim(), r.cells[r.cells.length - 1].textContent.trim()])`;
      const picker = `[...${view}.querySelector('select').options].map((o) => o.value)`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-backlog')} && !!${chipButton}`, 30000);
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${button('wg-view-backlog')}.click()`);
          await until(`!!${table}?.querySelector('tbody tr')`, 10000);
          await evaluate(
            `(() => { const s = ${view}.querySelector('select'); s.value = '*'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${rows}.length === 2`, 5000);
          const on = { rows: await evaluate(rows), picker: await evaluate(picker) };
          assert.deepEqual(
            on.rows.map((r) => r[0]),
            ['🪨 F-009', '🌱 F-001'],
          );
          assert.deepEqual(on.picker, ['*', 'alpha', 'beta']);

          // Beta off: its record and its project leave the Backlog; Alpha's step starts first, so it ends sooner.
          await toggleBeta(evaluate, until, words.one);
          await until(`${rows}.length === 1`, 5000);
          const off = await evaluate(rows);
          assert.deepEqual(off[0]?.[0], '🌱 F-001');
          assert.deepEqual(await evaluate(picker), ['alpha']);
          assert.notEqual(off[0][2], on.rows[1][2], "Alpha's forecast end without Beta's steps before it");
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), NO_FINDINGS, 'axe with Beta off');

          // On again: the Backlog as before.
          await toggleBeta(evaluate, until, words.all);
          await evaluate(
            `(() => { const s = ${view}.querySelector('select'); s.value = '*'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${rows}.length === 2`, 5000);
          assert.deepEqual({ rows: await evaluate(rows), picker: await evaluate(picker) }, on);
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
