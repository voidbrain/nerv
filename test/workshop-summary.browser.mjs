// @ts-check
// F-166-T02, F-166-T07: the Workshop's Summary tab, in Chrome (run `npm run build` first): one table with a row per
// project (label, open steps, yours, agent runway, harness version, last audit, then a column per procedure: those every
// project runs first, those only some run after, marked), a solution-wide table, and a chosen project's reviews with
// last and next run, an overdue one said in words; Italian and English; axe clean; phone width. Neutral invented data.
// F-166-T07 (deliberate, owner 2026-12-05): one comparative table replaces the card per project.
// F-166-T16: the solution-wide table takes the same marks and in-place panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { holdRequests } from './fixtures/hold-requests.mjs';
import { summaryHeads } from './fixtures/summary-heads.mjs';
import { AXE_SOURCE, axeRun, svgStill, textContrast } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  // F-166-T14: a mark glyph beside its screen-reader word; axe cannot decide symbols, textContrast measures them.
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  '[data-testid="li-summary-solution"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  '[data-testid="li-summary-procedures"] .bx-data-table-mark':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  // F-166-T09 (deliberate, owner 2026-12-05): each review named by what it does, with one line on what it looks for
  [
    'en',
    {
      tab: 'Summary',
      builtViews: 'Built views',
      notAdopted: 'not adopted',
      guide: 'Open guide',
      overdue: 'overdue',
      open: 'Open steps',
      runway: 'Agent runway',
      kind: 'Keep the rules working',
      audit: 'Health check',
      lastAudit: 'Last audit',
      help: "Whether the project's rules and checks still catch what they should",
      gap: 'Gap review',
      behind: 'behind',
      latest: 'latest',
      models: 'Suitable models',
      notServed: 'not served yet',
      dec2: /\b2 Dec\b/,
      dec5: /\b5 Dec\b/,
      december: /December/,
      week: 'Week of',
      hoursLeft: 'Hours left by project, area and record',
      solutionWord: 'Solution',
      back: 'Back:',
      openPr: 'Not yet on main: 1 h of agent work, in steps with an open PR: 1.',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      builtViews: 'Viste generate',
      notAdopted: 'non adottato',
      guide: 'Apri guida',
      overdue: 'in ritardo',
      open: 'Passi aperti',
      runway: 'Autonomia degli agenti',
      kind: 'Regole in ordine',
      audit: 'Controllo generale',
      lastAudit: 'Ultimo audit',
      help: 'Se regole e controlli del progetto colgono ancora ciò che devono',
      gap: 'Revisione delle lacune',
      behind: 'indietro',
      latest: 'l’ultima',
      models: 'Modelli adatti',
      notServed: 'non ancora fornito',
      dec2: /\b2 dic\b/,
      dec5: /\b5 dic\b/,
      december: /dicembre/,
      week: 'Settimana del',
      hoursLeft: 'Ore rimaste per progetto, area e scheda',
      solutionWord: 'Soluzione',
      back: 'Indietro:',
      openPr: 'Non ancora su main: 1 h di lavoro degli agenti, nei passi con una PR aperta: 1.',
    },
  ],
])) {
  test(`the Summary tab shows each project's numbers and reviews (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-summary-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-summary-home-'));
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
      source: { file: `docs/work/tasks/${id.split(':')[1]}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        // F-170-T19: a step with an open PR: its work is done but not on main yet.
        { ...node('alpha:F-001-T01', 'available'), prs: [{ number: 7, state: 'open', ci: 'pending' }] },
        node('alpha:F-001-T02', 'locked', 'decision'),
        // F-166-T29 (deliberate): the charts count open steps unless Show done is on, so Beta's step is open, with
        // no hours left (it was done, which the charts now leave out).
        { ...node('beta:F-002-T01', 'locked'), remainingHours: 0 },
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
      // F-149-T06: merged PRs per week from work_stats.
      liveIndexMerged: () => ({
        state: 'ready',
        weeks: ['2026-11-23', '2026-11-30'],
        repos: [{ repo: 'alpha', values: [2, 3] }],
      }),
      liveIndexRunway: () => ({
        state: 'ready',
        runway: [{ repo: 'alpha', agentHours: 3.5, atLeast: true, unestimated: [], blocks: [], unblockOwnerHours: 1 }],
        nothingToDo: [],
        unknown: [],
      }),
      liveIndexHealth: () => ({
        state: 'ready',
        projects: [
          {
            repo: 'alpha',
            harnessVersion: '11.1.0',
            latestHarness: '12.0.0',
            harnessOptIns: {
              builtViews: 'on',
              jsonRecords: 'absent',
              axePerRoute: 'absent',
              entities: 'absent',
              auditEnforced: 'absent',
              coverageEnforced: 'absent',
              pinnedCiActions: 'absent',
              workOrder: 'absent',
              estimates: 'off',
            },
            bricksVersion: '0.9.2',
            latestBricks: '0.10.0',
            lastAudit: '2026-12-02',
            reviews: [
              {
                kind: 'audit',
                last: '2026-12-02',
                days: 7,
                due: '2026-12-09',
                overdue: false,
                guide: 'docs/agents/audit.md',
                guideSentence: 'Invented guide sentence.',
              },
              { kind: 'maintenance', last: '2026-11-20', days: 7, due: '2026-11-27', overdue: true },
            ],
            activities: [
              { kind: 'ci', trigger: 'event', last: '2026-12-01', next: null, state: 'overdue', evidence: null },
            ],
          },
          {
            repo: 'beta',
            harnessVersion: null,
            bricksVersion: null,
            latestBricks: '0.10.0',
            lastAudit: null,
            reviews: [
              { kind: 'audit', last: null, days: 7, due: null, overdue: true },
              {
                kind: 'gap-review',
                last: null,
                days: 7,
                due: null,
                overdue: true,
                guide: 'docs/agents/gap-review.md',
                guideSentence: 'Invented gap sentence.',
              },
            ],
          },
        ],
        solutionRepo: 'beta',
        solution: [{ kind: 'gap-review', last: '2026-12-05', next: null, state: 'due', evidence: null, gaps: 2 }],
      }),
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    // B-320: the views (Show done) the Summary reads when it opens are answered late, as under load.
    const views = holdRequests(server, (req) => req.method === 'GET' && req.url === '/api/live-index/views');
    const card = (repo) => `document.querySelector('[data-testid="li-summary-project"][data-repo="${repo}"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        const size = (/** @type {number} */ width, /** @type {number} */ height, mobile = false) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
        // The whole Summary in the window: axe gives no answer for a cell that the window's edge cuts.
        await size(1440, 1600);
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        // the language arrives from the service just after the first render
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]').textContent.trim() === ${JSON.stringify(words.tab)}`,
          10000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        const table = `document.querySelector('[data-testid="li-summary-projects"]')`;
        await until(`${table}?.querySelectorAll('tbody tr').length === 2`, 10000);
        const heads = await summaryHeads(evaluate, table, words.audit);
        assert.ok(heads.includes(words.open), `${words.open} in ${heads}`);
        // F-170-T19: the work in open PRs, not yet on main, said in hours.
        const openPr = await evaluate(
          `document.querySelector('[data-testid="li-summary-open-pr"]')?.textContent.trim()`,
        );
        assert.ok(openPr?.startsWith(words.openPr), `open PR work: ${openPr}`);
        const shared = heads.indexOf(words.audit);
        const some = heads.findIndex((h) => h.endsWith('*'));
        assert.ok(shared > 0 && some > shared, `the shared procedure before the project-only one, marked: ${heads}`);
        const row = (repo) =>
          `[...${table}.querySelectorAll('tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(repo)}))`;
        const alpha = await evaluate(`${row('Alpha')}.textContent.replace(/\\s+/g, ' ')`);
        for (const part of ['Alpha', '3.5 h', '11.1.0', words.overdue])
          assert.ok(alpha.includes(part), `${part} in "${alpha}"`);
        // F-166-T14 (owner 2026-12-05, "too dense"): the project is its icon, named on hover and for screen readers;
        // each procedure a mark (✓ • ✗ ?) with its word for screen readers; Last audit and Health check are one column;
        // every header explains itself on hover and focus; a legend says what the marks mean.
        assert.equal(
          await evaluate(`${row('Alpha')}.querySelector('td [title]')?.getAttribute('title')`),
          'Alpha',
          'the project icon is named on hover',
        );
        assert.equal(
          heads.filter((h) => h === words.audit || h === words.lastAudit).length,
          1,
          `one audit column: ${heads}`,
        );
        const marks = await evaluate(
          `[...${row('Alpha')}.querySelectorAll('button[data-state]')].map((b) => b.dataset.state)`,
        );
        assert.ok(
          marks.includes('overdue') && marks.every((m) => ['fine', 'due', 'overdue', 'unknown'].includes(m)),
          `marks: ${marks}`,
        );
        assert.equal(
          await evaluate(
            `[...${table}.querySelectorAll('th')].filter((h) => !h.querySelector('[title], .bx-data-table-head-tip')).length`,
          ),
          0,
          'every header has a hint',
        );
        assert.ok(
          (await evaluate(`document.querySelector('[data-testid="li-summary-legend"]')?.textContent ?? ''`)).includes(
            '✓',
          ),
          'a legend line',
        );
        // F-166-T15 (owner 2026-12-05, "format dates (everywhere)"): days read as NERV writes them, never ISO
        assert.match(alpha, words.dec2, `the last audit as a day: ${alpha}`);
        assert.doesNotMatch(alpha, /\d{4}-\d{2}-\d{2}/, `no ISO date: ${alpha}`);
        assert.match(await evaluate(`${row('Beta')}.textContent`), /–/, 'a procedure a project does not run reads –');
        // F-166-T11: the Bricks version beside the harness version, marked when behind the newest release
        assert.ok(heads.includes('Bricks'), `a Bricks column: ${heads}`);
        assert.ok(alpha.includes(`0.9.2 · ${words.behind} 0.10.0`), `alpha is behind: ${alpha}`);
        // F-166-T25 (owner 2026-12-08: "✓ if last, ✗ if old, - if not used"; "^0.14.1 dont break"): Harness and Bricks
        // as marks with the version on hover and for screen readers; "–" for a project that does not use it.
        const cellOf = (repo, head) =>
          `${row(repo)}.children[[...${table}.querySelectorAll('th')].findIndex((h) => h.textContent.includes(${JSON.stringify(head)}))]`;
        assert.deepEqual(
          await evaluate(
            `[${cellOf('Alpha', 'Harness')}.querySelector('[data-state]')?.dataset.state, ${cellOf('Alpha', 'Harness')}.querySelector('[data-state]')?.title]`,
          ),
          ['overdue', `11.1.0 · ${words.behind} 12.0.0`],
          'an older harness reads ✗ with its version on hover',
        );
        assert.equal(
          await evaluate(`${cellOf('Alpha', 'Bricks')}.querySelector('[data-state]')?.dataset.state`),
          'overdue',
        );
        assert.deepEqual(
          await evaluate(
            `[${cellOf('Beta', 'Harness')}.textContent.trim(), ${cellOf('Beta', 'Bricks')}.textContent.trim()]`,
          ),
          ['–', '–'],
          'beta uses neither',
        );
        // "openbando at least 0 h": a project the runway does not name has 0 h of agent runway, never a blank cell.
        assert.equal(await evaluate(`${cellOf('Beta', words.runway)}.textContent.trim()`), '0 h');
        // F-166-T38: a column per harness opt-in, as marks: on ✓, off •, not named "not adopted", never blank; a
        // project whose index row does not serve them reads ?.
        assert.ok(heads.includes(words.builtViews), `an opt-in column: ${heads}`);
        const optIn = (repo) => `${cellOf(repo, words.builtViews)}.querySelector('[data-state]')`;
        assert.equal(await evaluate(`${optIn('Alpha')}?.dataset.state`), 'fine');
        assert.equal(await evaluate(`${optIn('Beta')}?.dataset.state`), 'unknown');
        assert.ok(
          (await evaluate(`${row('Alpha')}.textContent`)).includes(words.notAdopted),
          'an opt-in the project does not name reads not adopted',
        );
        // Harness, Bricks and every opt-in column centre their marks, as the review columns do.
        const centred = ['center', 'center', 'center'];
        const colAlign = (i) =>
          `[${table}.querySelectorAll('th')[${i}], ${row('Alpha')}.children[${i}], ${row('Beta')}.children[${i}]].map((el) => getComputedStyle(el).textAlign)`;
        const colIndex = (head) =>
          `[...${table}.querySelectorAll('th')].findIndex((h) => h.textContent.includes(${JSON.stringify(head)}))`;
        const optStart = await evaluate(colIndex(words.builtViews));
        const colCount = await evaluate(`${table}.querySelectorAll('th').length`);
        assert.ok(optStart >= 0 && colCount > optStart, `opt-in columns from ${optStart} of ${colCount}`);
        for (const head of ['Harness', 'Bricks']) {
          const i = await evaluate(colIndex(head));
          assert.deepEqual(await evaluate(colAlign(i)), centred, `${head} column is centred`);
        }
        for (let i = optStart; i < colCount; i++) {
          assert.deepEqual(await evaluate(colAlign(i)), centred, `opt-in column ${i} is centred`);
        }
        const solution = await evaluate(
          `document.querySelector('[data-testid="li-summary-solution"]').textContent.replace(/\\s+/g, ' ')`,
        );
        assert.ok(solution.includes(words.gap), solution);
        assert.doesNotMatch(solution, /\d{4}-\d{2}-\d{2}/, `no ISO date: ${solution}`);
        // F-166-T16 (deliberate, owner 2026-12-05 summary-v2): the solution-wide checks take the Projects table's marks
        // and panel; what each looks for moves into its panel, and a check not served yet reads ? with its words.
        const sol = `document.querySelector('[data-testid="li-summary-solution"]')`;
        const solMark = (kind) =>
          `[...${sol}.querySelectorAll('tbody tr')].find((r) => r.textContent.includes(${JSON.stringify(kind)}))?.querySelector('button[data-state]')`;
        assert.equal(await evaluate(`${solMark(words.gap)}?.dataset.state`), 'due', 'the gap review is due');
        assert.match(await evaluate(`${solMark(words.gap)}.title`), words.dec5, 'its last run on hover');
        assert.deepEqual(
          await evaluate(`[${solMark(words.models)}?.dataset.state, ${solMark(words.models)}?.title]`),
          ['unknown', words.notServed],
          'a check not served yet reads ? with "not served yet" on hover',
        );
        assert.equal(
          await evaluate(`[...${sol}.querySelectorAll('th')].filter((h) => !h.querySelector('[title]')).length`),
          0,
          'every solution header has a hint',
        );
        // F-166-T13: no Charts tab; the Summary shows the charts after the two tables
        assert.equal(
          await evaluate(`!!document.querySelector('[data-testid="li-tab-charts"]')`),
          false,
          'no Charts tab',
        );
        await until(
          `!!document.querySelector('[data-testid="li-summary"] [data-testid="li-charts"] bx-donut-chart')`,
          10000,
        );
        // F-166-T31 (deliberate, owner 2026-12-10, "charts projects areas"): the charts come before the tables.
        assert.equal(
          await evaluate(
            `!!(document.querySelector('[data-testid="li-summary-solution"]').compareDocumentPosition(document.querySelector('[data-testid="li-charts"]')) & Node.DOCUMENT_POSITION_PRECEDING)`,
          ),
          true,
          'the charts come before the solution-wide table',
        );
        // F-149-T05 (owner 2026-12-04: "can use just the proj icon so dont need to rotate (proper proj name on hover)"):
        // the steps chart draws a project's icon unrotated under its column, its name on hover; a project without an
        // icon keeps its name; the table keeps the names.
        const steps = `document.querySelector('[data-testid="li-charts"] > bx-stacked-bar-chart')`;
        await until(`!!${steps}?.querySelector('svg')`, 10000);
        assert.deepEqual(
          await evaluate(
            `[...${steps}.querySelectorAll('svg text.bx-chart-icon')].map((t) => [t.firstChild.textContent.trim(), t.querySelector('title')?.textContent, t.getAttribute('transform')])`,
          ),
          [['🅰️', 'Alpha', null]],
        );
        // F-181-T49: NERV's own rule gives the icon the text colour, whatever colour the chart's other words have.
        assert.equal(
          await evaluate(
            `(() => { const c = ${steps}; c.style.setProperty('--bx-chart-fg', 'rgb(1, 2, 3)'); c.style.color = 'var(--text)';
              const seen = getComputedStyle(c.querySelector('svg text.bx-chart-icon')).fill === getComputedStyle(c).color;
              c.style.removeProperty('--bx-chart-fg'); c.style.color = ''; return seen; })()`,
          ),
          true,
          'the icon is drawn in --text',
        );
        assert.ok(
          (
            await evaluate(
              `[...${steps}.querySelectorAll('svg text:not(.bx-chart-icon)')].map((t) => t.textContent).join(' ')`,
            )
          ).includes('Beta'),
          'a project with no icon keeps its name',
        );
        assert.match(
          await evaluate(`${steps}.querySelector('table').textContent`),
          /Alpha[\s\S]*Beta|Beta[\s\S]*Alpha/,
        );
        // F-149-T06: merged PRs per week, a bricks chart with its data table; the old "not served yet" note is gone.
        const prs = `document.querySelector('[data-testid="li-charts"] [data-testid="li-chart-prs"]')`;
        await until(`!!${prs}?.querySelector('svg')`, 10000);
        const prRows = await evaluate(
          `[...${prs}.querySelectorAll('table tbody tr')].map(r => [...r.children].map(c => c.textContent.trim()).join('|'))`,
        );
        assert.ok(
          prRows.some((r) => r.startsWith(`${words.week} 23`) && r.endsWith('|2')),
          prRows.join(' / '),
        );
        assert.ok(
          prRows.some((r) => r.startsWith(`${words.week} 30`) && r.endsWith('|3')),
          prRows.join(' / '),
        );
        assert.ok((await evaluate(`${prs}.textContent`)).includes('Alpha'), 'each project by its name');
        // F-149-T04: hours left as a sunburst, solution → project → area → record, with its data table; a click
        // zooms into a project and the centre goes back; axe and SVG text contrast in dark and light.
        const sun = `document.querySelector('[data-testid="li-charts"] bx-sunburst-chart')`;
        await until(`!!${sun}?.querySelector('svg')`, 10000);
        assert.ok((await evaluate(`${sun}.textContent`)).includes(words.hoursLeft), 'the sunburst is named');
        assert.equal(
          await evaluate(`${sun}.querySelector('.bx-chart-centre-label').textContent.trim()`),
          words.solutionWord,
        );
        const sunTable = await evaluate(
          `[...${sun}.querySelectorAll('table tbody tr')].map(r => [...r.children].map(c => c.textContent.trim()).join('|')).join(' / ')`,
        );
        assert.match(sunTable, /Alpha/, `the table lists the project: ${sunTable}`);
        assert.match(sunTable, /F-001/, `and its record: ${sunTable}`);
        assert.doesNotMatch(sunTable, /Beta/, 'a project with nothing left is not drawn');
        await evaluate(
          `[...${sun}.querySelectorAll('g.bx-chart-datum')].find(g => g.getAttribute('aria-label').startsWith('Alpha')).dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
        );
        await until(`${sun}.querySelector('.bx-chart-centre-label')?.textContent.trim() === 'Alpha'`, 5000);
        // An answer that changes nothing drawn (the late views) keeps the zoom.
        await views.release();
        await new Promise((done) => setTimeout(done, 500));
        assert.equal(await evaluate(`${sun}.querySelector('.bx-chart-centre-label').textContent.trim()`), 'Alpha');
        // The centre's label follows its text: wait for it rather than read it once (null on a slow Windows run).
        await until(`!!${sun}.querySelector('g.bx-chart-centre')?.getAttribute('aria-label')`, 5000);
        assert.ok(
          (await evaluate(`${sun}.querySelector('g.bx-chart-centre').getAttribute('aria-label')`)).startsWith(
            words.back,
          ),
          'zoomed in, the centre names the way back',
        );
        await evaluate(
          `${sun}.querySelector('g.bx-chart-centre').dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
        );
        await until(
          `${sun}.querySelector('.bx-chart-centre-label')?.textContent.trim() === ${JSON.stringify(words.solutionWord)}`,
          5000,
        );
        // Metric (Steps/Hours) and Breakdown (Status/Type of job/Areas) switches update the charts cleanly.
        await evaluate(`document.querySelector('[data-testid="li-metric-hours"]').click()`);
        await until(
          `document.querySelector('[data-testid="li-metric-hours"]').getAttribute('aria-pressed') === 'true'`,
          5000,
        );
        await evaluate(`document.querySelector('[data-testid="li-breakdown-area"]').click()`);
        await until(
          `document.querySelector('[data-testid="li-breakdown-area"]').getAttribute('aria-pressed') === 'true'`,
          5000,
        );
        await evaluate(`document.querySelector('[data-testid="li-breakdown-category"]').click()`);
        await until(
          `document.querySelector('[data-testid="li-breakdown-category"]').getAttribute('aria-pressed') === 'true'`,
          5000,
        );
        await evaluate(`document.querySelector('[data-testid="li-metric-steps"]').click()`);
        await evaluate(`document.querySelector('[data-testid="li-breakdown-status"]').click()`);
        await evaluate(AXE_SOURCE);
        const pick = (index, value) =>
          evaluate(
            `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
          );
        for (const theme of ['eva', 'simple']) {
          for (const mode of ['light', 'dark']) {
            await pick(1, theme);
            await pick(2, mode);
            await new Promise((done) => setTimeout(done, 150));
            assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe on the Summary charts · ${theme} ${mode}`);
            assert.deepEqual(
              await evaluate(textContrast('[data-testid="li-charts"]')),
              [],
              `chart text contrast · ${theme} ${mode}`,
            );
            // Colours ease after a theme switch: measured once they settle (up to 2 s).
            await until(`${textContrast('[data-testid="li-summary-projects"]')}.length === 0`, 2000).catch(() => {});
            assert.deepEqual(
              await evaluate(textContrast('[data-testid="li-summary-projects"]')),
              [],
              `project table contrast, marks included · ${theme} ${mode}`,
            );
            assert.deepEqual(
              await evaluate(textContrast('[data-testid="li-summary-solution"]')),
              [],
              `solution table contrast, marks included · ${theme} ${mode}`,
            );
          }
        }
        // F-166-T14: a mark opens the project's reviews in a panel in place under its row; Escape closes it and focus
        // returns to the mark. No list below the tables any more.
        assert.equal(await evaluate(`!!${card('alpha')}`), false, 'nothing below the table until a mark is opened');
        await evaluate(`${row('Alpha')}.querySelector('button[data-state]').click()`);
        await until(`!!${card('alpha')}`, 10000);
        assert.equal(
          await evaluate(`${card('alpha')}.closest('tr')?.previousElementSibling === ${row('Alpha')}`),
          true,
          'the panel opens in place under its row',
        );
        const reviews = await evaluate(`${card('alpha')}.textContent`);
        assert.ok(
          reviews.includes(words.kind) && reviews.includes(words.help),
          `name and what it looks for: ${reviews}`,
        );
        assert.doesNotMatch(
          await evaluate(
            `[...${card('alpha')}.querySelectorAll('[aria-hidden="true"]')].map((e) => e.textContent).join(' ')`,
          ),
          /\d{4}-\d{2}-\d{2}/,
          'the reviews show no ISO date',
        );
        // F-166-T24 (owner 2026-12-08: "where are the details of all the fields after find skills? a table in the
        // details would be better ordered"): every procedure of the row, activities too, as a table in the columns'
        // order: name, what it checks, last, next, state, actions.
        const procs = `${card('alpha')}.querySelector('[data-testid="li-summary-procedures"]')`;
        const procHeads = await evaluate(`[...${procs}.querySelectorAll('th')].map((h) => h.textContent.trim())`);
        const projectHeads = heads.map((h) => h.replace(/ \*$/, ''));
        assert.equal(procHeads.length, 6, `six columns: ${procHeads}`);
        const names = await evaluate(
          `[...${procs}.querySelectorAll('tbody tr')].filter((r) => r.querySelector('td')).map((r) => r.cells[0].textContent.trim())`,
        );
        assert.deepEqual(
          names,
          projectHeads.filter((h) => names.includes(h)),
          `in the columns' order: ${names} / ${projectHeads}`,
        );
        assert.equal(names.length, 3, `audit, maintenance and the CI activity: ${names}`);
        // F-166-T32: a review's line is its guide's first sentence, and Open guide reads the guide in the dialog.
        assert.ok(
          (await evaluate(`${procs}.textContent`)).includes('Invented guide sentence.'),
          'the guide sentence explains the review',
        );
        assert.equal(
          await evaluate(
            `[...${procs}.querySelectorAll('button.bx-data-table-action')].filter((b) => b.textContent.trim() === ${JSON.stringify(words.guide)}).length`,
          ),
          1,
          'Open guide where the index names a guide',
        );
        await evaluate(
          `[...${procs}.querySelectorAll('button.bx-data-table-action')].find((b) => b.textContent.trim() === ${JSON.stringify(words.guide)}).click()`,
        );
        await until(`document.querySelector('dialog[open]')?.textContent.includes('docs/agents/audit.md')`, 10000);
        await evaluate(`document.querySelector('dialog[open] [data-testid="li-summary-doc-close"]').click()`);
        await until(`!document.querySelector('dialog[open]')`, 10000);
        assert.ok(
          (await evaluate(`${procs}.querySelector('[data-state="overdue"]')?.textContent ?? ''`)).includes(
            words.overdue,
          ),
          'an overdue review is said in words',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the Summary tab');
        assert.deepEqual(
          await evaluate(textContrast('[data-testid="li-summary-procedures"]')),
          [],
          'the panel table contrast, marks included',
        );
        // Escape closes the panel and focus returns to the mark that opened it.
        await evaluate(
          `${card('alpha')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await until(`!${card('alpha')}`, 5000);
        assert.equal(
          await evaluate(`document.activeElement?.hasAttribute('data-state')`),
          true,
          'focus back on the mark',
        );
        // F-166-T23: the project icon opens the same panel in place; Escape closes it and focus returns to the icon.
        await evaluate(`${row('Alpha')}.querySelector('button.bx-data-table-icon-cell').click()`);
        await until(`!!${card('alpha')}`, 10000);
        assert.equal(
          await evaluate(
            `${row('Alpha')}.querySelector('button.bx-data-table-icon-cell').getAttribute('aria-expanded')`,
          ),
          'true',
          'the icon says its panel is open',
        );
        await evaluate(
          `${card('alpha')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
        );
        await until(`!${card('alpha')}`, 5000);
        assert.equal(
          await evaluate(`document.activeElement?.classList.contains('bx-data-table-icon-cell')`),
          true,
          'focus back on the icon',
        );
        // F-166-T16: a solution-wide mark opens the same panel in place: what the check looks for, its last run and
        // result; Escape closes it and focus returns to the mark.
        const check = `document.querySelector('[data-testid="li-summary-check"][data-kind="gap-review"]')`;
        await evaluate(`${solMark(words.gap)}.click()`);
        await until(`!!${check}`, 10000);
        assert.equal(
          await evaluate(
            `${check}.closest('tr')?.previousElementSibling?.textContent.includes(${JSON.stringify(words.gap)})`,
          ),
          true,
          'the panel opens in place under its row',
        );
        const said = await evaluate(`${check}.textContent.replace(/\\s+/g, ' ')`);
        assert.ok(said.includes('Invented gap sentence.') && said.includes('2'), said);
        // F-166-T32: the solution check's guide, from the solution repository's review of that kind.
        assert.equal(
          await evaluate(`${check}.querySelector('[data-testid="li-summary-check-guide"]')?.textContent.trim()`),
          words.guide,
        );
        assert.match(
          await evaluate(`${check}.querySelector('time [aria-hidden="true"]')?.textContent ?? ''`),
          words.dec5,
        );
        assert.match(await evaluate(`${check}.querySelector('time')?.getAttribute('title') ?? ''`), words.december);
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with the solution panel open');
        await evaluate(`${check}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(`!${check}`, 5000);
        assert.equal(
          await evaluate(`document.activeElement === ${solMark(words.gap)}`),
          true,
          'focus back on the mark',
        );
        await size(390, 844, true);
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
